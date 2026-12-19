import { app, ipcMain, net, shell } from "electron";
import { spawn } from "node:child_process";
import { createWriteStream, existsSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import log from "electron-log";
import Service, { EventEmitterService } from "../service";
import { DependencyConstructor } from "~shared/types";
import MemoryStore from "../memorystore";
import ConfigStore from "../configstore";
import { MemoryStoreSchema } from "~shared/store/schema";
import { AppUpdateRelease } from "~shared/autoupdater/types";

// Updates are installed from the GitHub releases of this repository
export const UPDATE_REPOSITORY = "ItsTauTvyDas/ytmdesktop-with-adblocker";
const RELEASES_URL = `https://github.com/${UPDATE_REPOSITORY}/releases`;
const RELEASES_API_URL = `https://api.github.com/repos/${UPDATE_REPOSITORY}/releases`;

export interface AutoUpdaterEvents {
  "checking": [];
  "available": [];
  "not-available": [];
  "downloaded": [];
  "error": [];
}

export enum AutoUpdaterState {
  Checking,
  Available,
  NotAvailable,
  Downloaded,
  Error
}

type GitHubRelease = {
  tag_name: string;
  name: string | null;
  body: string | null;
  html_url: string;
  draft: boolean;
  prerelease: boolean;
  published_at: string;
  assets: { name: string; browser_download_url: string; size: number }[];
};

type ParsedVersion = { core: number[]; prerelease: (number | string)[] };

function parseVersion(version: string): ParsedVersion | null {
  const match = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(version.trim());
  if (!match) return null;
  return {
    core: [Number(match[1]), Number(match[2]), Number(match[3])],
    prerelease: match[4] ? match[4].split(".").map(part => (/^\d+$/.test(part) ? Number(part) : part)) : []
  };
}

/**
 * Semver comparison of two versions, returns a positive number when a is newer than b
 */
export function compareVersions(a: string, b: string): number {
  const va = parseVersion(a);
  const vb = parseVersion(b);
  if (!va || !vb) return 0;

  for (let i = 0; i < 3; i++) {
    if (va.core[i] !== vb.core[i]) return va.core[i] - vb.core[i];
  }

  // A version without a prerelease part is newer than the same version with one
  if (!va.prerelease.length || !vb.prerelease.length) return vb.prerelease.length - va.prerelease.length;

  for (let i = 0; i < Math.max(va.prerelease.length, vb.prerelease.length); i++) {
    const pa = va.prerelease[i];
    const pb = vb.prerelease[i];
    if (pa === undefined) return -1;
    if (pb === undefined) return 1;
    if (pa === pb) continue;
    if (typeof pa === "number" && typeof pb === "number") return pa - pb;
    if (typeof pa === "number") return -1;
    if (typeof pb === "number") return 1;
    return pa < pb ? -1 : 1;
  }
  return 0;
}

function installerAssetMatcher(): ((name: string) => boolean) | null {
  if (process.platform === "win32") {
    return name => name.endsWith(`.Setup.${process.arch}.exe`);
  }

  if (process.platform === "linux") {
    const arch = process.arch === "x64" ? "x86_64" : process.arch;
    const extension = existsSync("/usr/bin/dpkg") ? "deb" : existsSync("/usr/bin/rpm") ? "rpm" : null;
    if (!extension) return null;
    return name => name.endsWith(`.${arch}.${extension}`);
  }

  return null;
}

export default class AutoUpdater extends EventEmitterService<AutoUpdaterEvents> {
  public static override readonly dependencies: DependencyConstructor<Service>[] = [MemoryStore<MemoryStoreSchema>, ConfigStore];

  private state = AutoUpdaterState.NotAvailable;
  private releases: GitHubRelease[] = [];
  private busy = false;
  private downloadedInstaller: string | null = null;
  private downloadedVersion: string | null = null;

  private _initialized = false;
  public get initialized() {
    return this._initialized;
  }

  /**
   * Installing updates needs a packaged app and an installer published for this platform
   */
  public isDisabled() {
    if (!app.isPackaged) return true;
    return installerAssetMatcher() === null;
  }

  public isAutoUpdateEnabled() {
    return this.getDependency(ConfigStore).get("general.autoUpdate") !== false;
  }

  public override onPreInitialized() {}

  public override onInitialized() {
    if (this._initialized) throw new Error("AutoUpdater is already initialized!");
    this._initialized = true;

    const memoryStore = this.getDependency(MemoryStore<MemoryStoreSchema>);
    memoryStore.set("autoUpdaterDisabled", this.isDisabled());
    memoryStore.set("autoUpdaterProgress", null);
    memoryStore.set("autoUpdaterVersion", null);

    ipcMain.handle("autoUpdater:isUpdateAvailable", () => this.state === AutoUpdaterState.Available);
    ipcMain.handle("autoUpdater:isUpdateDownloaded", () => this.state === AutoUpdaterState.Downloaded);
    ipcMain.handle("autoUpdater:listReleases", async () => await this.listUpdateReleases());
    ipcMain.handle("autoUpdater:install", async (_event, version: unknown) => {
      if (typeof version !== "string") return false;
      return await this.downloadUpdate(version);
    });
    ipcMain.handle("autoUpdater:openReleasesPage", () => shell.openExternal(RELEASES_URL));
    ipcMain.on("app:checkForUpdates", () => {
      this.checkForUpdates(false).catch(err => log.error("AutoUpdater check failed", err));
    });
    ipcMain.on("app:restartApplicationForUpdate", () => {
      this.quitAndInstall();
    });

    log.info(`AutoUpdater initialized with releases from ${UPDATE_REPOSITORY}`);
  }

  public override onPostInitialized() {}

  public override onTerminated() {}

  /**
   * Releases newer than the running version that have an installer for this platform, newest first
   */
  public async listUpdateReleases(): Promise<AppUpdateRelease[]> {
    await this.fetchReleases();
    const matches = installerAssetMatcher();
    return this.releases
      .filter(release => !release.draft && parseVersion(release.tag_name) && compareVersions(release.tag_name, app.getVersion()) > 0)
      .filter(release => !matches || release.assets.some(asset => matches(asset.name)))
      .sort((a, b) => compareVersions(b.tag_name, a.tag_name))
      .map(release => ({
        version: release.tag_name.replace(/^v/, ""),
        name: release.name || release.tag_name,
        prerelease: release.prerelease,
        publishedAt: release.published_at,
        url: release.html_url
      }));
  }

  /**
   * Release notes of the running version
   */
  public async getCurrentReleaseNotes(): Promise<{ name: string; notes: string } | null> {
    const res = await net.fetch(`${RELEASES_API_URL}/tags/v${app.getVersion()}`, { headers: this.apiHeaders(), signal: AbortSignal.timeout(15000) });
    if (!res.ok) return null;
    const release = (await res.json()) as GitHubRelease;
    return { name: release.name || release.tag_name, notes: release.body ?? "" };
  }

  /**
   * Checks for the newest stable release. When automatic updates are on it is also downloaded
   *
   * @param wait Wait for the check (and download) to complete
   * @returns True if an update was downloaded
   */
  public async checkForUpdates(wait: boolean): Promise<boolean> {
    if (!this.initialized) throw new Error("AutoUpdater is not initialized!");
    if (this.busy) return false;

    const run = async () => {
      this.setState(AutoUpdaterState.Checking);
      let newest: AppUpdateRelease | undefined;
      try {
        newest = (await this.listUpdateReleases()).find(release => !release.prerelease);
      } catch (err) {
        log.warn("AutoUpdater failed to check for updates", err);
        this.setState(AutoUpdaterState.Error);
        return false;
      }

      if (!newest) {
        this.setState(AutoUpdaterState.NotAvailable);
        return false;
      }

      this.getDependency(MemoryStore<MemoryStoreSchema>).set("autoUpdaterVersion", newest.version);
      if (this.isDisabled() || !this.isAutoUpdateEnabled()) {
        this.setState(AutoUpdaterState.Available);
        return false;
      }

      return await this.downloadUpdate(newest.version);
    };

    if (wait) return await run();
    run();
    return false;
  }

  /**
   * Downloads the installer of a release newer than the running version
   */
  public async downloadUpdate(version: string): Promise<boolean> {
    if (this.isDisabled() || this.busy) return false;
    if (compareVersions(version, app.getVersion()) <= 0) return false;

    const release = this.releases.find(r => r.tag_name.replace(/^v/, "") === version);
    const matches = installerAssetMatcher();
    const asset = release && matches ? release.assets.find(a => matches(a.name)) : undefined;
    if (!asset) {
      log.warn(`AutoUpdater could not find an installer for ${version}`);
      this.setState(AutoUpdaterState.Error);
      return false;
    }

    const memoryStore = this.getDependency(MemoryStore<MemoryStoreSchema>);
    this.busy = true;
    memoryStore.set("autoUpdaterVersion", version);
    memoryStore.set("autoUpdaterProgress", 0);
    this.setState(AutoUpdaterState.Available);

    const dir = path.join(app.getPath("temp"), "ytmd-update");
    const dest = path.join(dir, asset.name);
    try {
      await fs.rm(dir, { recursive: true, force: true });
      await fs.mkdir(dir, { recursive: true });
      await this.downloadFile(asset.browser_download_url, dest, asset.size, progress => memoryStore.set("autoUpdaterProgress", progress));

      this.downloadedInstaller = dest;
      this.downloadedVersion = version;
      log.info(`AutoUpdater downloaded ${version} to ${dest}`);
      this.setState(AutoUpdaterState.Downloaded);
      return true;
    } catch (err) {
      log.error(`AutoUpdater failed to download ${version}`, err);
      await fs.rm(dest, { force: true });
      this.setState(AutoUpdaterState.Error);
      return false;
    } finally {
      this.busy = false;
      memoryStore.set("autoUpdaterProgress", null);
    }
  }

  /**
   * Runs the downloaded installer. On Windows the app quits and the installer starts the new version.
   * On Linux the package is opened in the system's package installer.
   */
  public quitAndInstall() {
    if (!this.downloadedInstaller) return;
    log.info(`AutoUpdater installing ${this.downloadedVersion}`);

    if (process.platform === "win32") {
      spawn(this.downloadedInstaller, [], { detached: true, stdio: "ignore" }).unref();
      app.quit();
    } else {
      shell.openPath(this.downloadedInstaller);
    }
  }

  private apiHeaders() {
    return {
      "Accept": "application/vnd.github+json",
      "User-Agent": `YTMDesktop-with-AdBlocker/${app.getVersion()}`
    };
  }

  private async fetchReleases() {
    const res = await net.fetch(`${RELEASES_API_URL}?per_page=50`, { headers: this.apiHeaders(), signal: AbortSignal.timeout(15000) });
    if (!res.ok) throw new Error(`GitHub releases request failed (HTTP ${res.status})`);
    this.releases = (await res.json()) as GitHubRelease[];
  }

  private async downloadFile(url: string, dest: string, size: number, onProgress: (percent: number) => void) {
    const res = await net.fetch(url);
    if (!res.ok || !res.body) throw new Error(`Download failed (HTTP ${res.status})`);
    const total = Number(res.headers.get("content-length")) || size;

    const out = createWriteStream(dest);
    const finished = new Promise<void>((resolve, reject) => {
      out.on("finish", resolve);
      out.on("error", reject);
    });

    let received = 0;
    let lastPercent = -1;
    const reader = res.body.getReader();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        received += value.length;
        if (!out.write(value)) await new Promise<void>(resolve => out.once("drain", resolve));
        const percent = total ? Math.floor((received / total) * 100) : 0;
        if (percent !== lastPercent) {
          lastPercent = percent;
          onProgress(percent);
        }
      }
    } catch (err) {
      out.destroy();
      throw err;
    }
    out.end();
    await finished;
  }

  private setState(state: AutoUpdaterState) {
    this.state = state;
    this.reconcileMemoryStoreState();

    switch (state) {
      case AutoUpdaterState.Checking:
        this.emit("checking");
        break;
      case AutoUpdaterState.Available:
        this.emit("available");
        break;
      case AutoUpdaterState.NotAvailable:
        this.emit("not-available");
        break;
      case AutoUpdaterState.Downloaded:
        this.emit("downloaded");
        break;
      case AutoUpdaterState.Error:
        this.emit("error");
        break;
    }
  }

  private reconcileMemoryStoreState() {
    const memoryStore = this.getDependency(MemoryStore<MemoryStoreSchema>);
    memoryStore.set("autoUpdaterChecking", this.state === AutoUpdaterState.Checking);
    memoryStore.set("autoUpdaterNotAvailable", this.state === AutoUpdaterState.NotAvailable);
    memoryStore.set("autoUpdaterAvailable", this.state === AutoUpdaterState.Available);
    memoryStore.set("autoUpdaterDownloaded", this.state === AutoUpdaterState.Downloaded);
    memoryStore.set("autoUpdaterErrored", this.state === AutoUpdaterState.Error);
  }
}
