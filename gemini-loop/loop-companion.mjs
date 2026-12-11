import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { createRequire } from "node:module";
import {
  readLocalVersionMeta,
  checkRemoteVersion,
  applyUpdateFromUrl,
} from "./updater.mjs";

const execFileAsync = promisify(execFile);

if (typeof globalThis.WebSocket !== "function" || typeof globalThis.fetch !== "function") {
  console.error(
    `[loop-companion] Node.js ${process.version} 缺少内置 fetch/WebSocket，请安装 Node.js 22+ (https://nodejs.org)。`
  );
  process.exit(1);
}

const IS_MAC = process.platform === "darwin";
const IS_WIN = process.platform === "win32";

const VERSION = "10.60";
const PORT = Number(process.env.HAKIMI_PORT) || 19829;
const BASE_DIR = path.dirname(fileURLToPath(import.meta.url));
const THEME_ROOT = path.resolve(BASE_DIR, "..");
const WEBM_DIR = path.join(BASE_DIR, "webm");
const SHEETS_DIR = path.join(BASE_DIR, "sheets");
const SOUNDS_DIR = path.join(BASE_DIR, "sounds");
const PLATES_DIR = path.join(BASE_DIR, "plates");
const PET_HTML_PATH = path.join(BASE_DIR, "pet-window.html");
const DIALOGUE_BANK_PATH = path.join(BASE_DIR, "dialogue-bank.js");
const PET_SCRIPT_PATH = path.join(BASE_DIR, "floating-pet.js");
const PET_WIN_SRC_PATH = path.join(BASE_DIR, "floating-pet-win.cs");
const PET_WIN_EXE_PATH = path.join(BASE_DIR, "floating-pet-win.exe");
const I18N_PATH = path.join(BASE_DIR, "i18n.js");
const VERSION_JSON_PATH = path.join(BASE_DIR, "version.json");
const require = createRequire(import.meta.url);
const I18N = require("./i18n.js");
const PET_LOG_PATH = path.join(BASE_DIR, "floating-pet.log");
const PREFS_PATH = path.join(BASE_DIR, "prefs.json");
const PREFS_BAK_PATH = path.join(BASE_DIR, "prefs.json.bak");
let prefsLoadCorrupt = false;
const BRAIN_DIR = path.join(os.homedir(), ".gemini", "antigravity", "brain");
const BG_PATH = path.join(THEME_ROOT, "themes", "custom", "bg.jpg");
const BG_VIDEO_PATH = path.join(THEME_ROOT, "themes", "custom", "bg.mp4");

function findWindowsCscPath() {
  if (!IS_WIN) return "";
  const windir = process.env.WINDIR || "C:\\Windows";
  const candidates = [
    path.join(windir, "Microsoft.NET", "Framework64", "v4.0.30319", "csc.exe"),
    path.join(windir, "Microsoft.NET", "Framework", "v4.0.30319", "csc.exe"),
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return "";
}

function hasWindowsWebView2Runtime() {
  if (!IS_WIN) return false;
  if (fs.existsSync(path.join(BASE_DIR, "WebView2Loader.dll"))) return true;
  const roots = [
    path.join(process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)", "Microsoft", "EdgeWebView", "Application"),
    path.join(process.env.ProgramFiles || "C:\\Program Files", "Microsoft", "EdgeWebView", "Application"),
    path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local"), "Microsoft", "EdgeWebView", "Application"),
    path.join(process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)", "Microsoft", "Edge", "Application"),
    path.join(process.env.ProgramFiles || "C:\\Program Files", "Microsoft", "Edge", "Application"),
  ];
  for (const root of roots) {
    try {
      if (!fs.existsSync(root)) continue;
      for (const entry of fs.readdirSync(root)) {
        if (fs.existsSync(path.join(root, entry, "EBWebView", "x64", "EmbeddedBrowserWebView.dll"))) {
          return true;
        }
      }
    } catch {}
  }
  return false;
}

function canUseWindowsNativePet() {
  if (!IS_WIN) return false;
  const hasHost = fs.existsSync(PET_WIN_EXE_PATH) || (fs.existsSync(PET_WIN_SRC_PATH) && Boolean(findWindowsCscPath()));
  return hasHost && hasWindowsWebView2Runtime();
}

const EXPLICIT_PET_MODE = (process.env.PET_HOST_MODE || "").trim().toLowerCase();
let USE_EMBEDDED_PET =
  EXPLICIT_PET_MODE === "embedded"
    ? true
    : EXPLICIT_PET_MODE === "native"
      ? false
      : IS_MAC
        ? false
        : IS_WIN
          ? !canUseWindowsNativePet()
          : true;

function getDevToolsPortFiles() {
  if (IS_MAC) {
    return [path.join(os.homedir(), "Library", "Application Support", "Antigravity", "DevToolsActivePort")];
  }
  if (IS_WIN) {
    const appData = process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming");
    const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
    return [
      ...new Set([
        path.join(appData, "Antigravity", "DevToolsActivePort"),
        path.join(localAppData, "Antigravity", "DevToolsActivePort"),
      ]),
    ];
  }
  const xdg = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config");
  return [path.join(xdg, "Antigravity", "DevToolsActivePort")];
}
const DEVTOOLS_ACTIVE_PORT_FILES = getDevToolsPortFiles();

const ALLOWED_WEBM_RE = /^[a-z0-9_]+\.webm$/;
const ALLOWED_WEBP_RE = /^[a-z0-9_]+\.webp$/;
const ALLOWED_WAV_RE = /^[a-z0-9_]+\.wav$/;
const ALLOWED_PLATE_RE = /^[a-z0-9-]+\.png$/;
const DIM_LEVELS = [0.38, 0.52, 0.68, 0.78];
const BLUR_LEVELS = [0, 6, 14, 24];
const THEME_PRESETS = ["crystal", "velvet", "aurora"];
const VALID_EGG_IDS = new Set([
  // Touch (6)
  "zerog",
  "musicbox",
  "tokentax",
  "tail_alarm",
  "ahoge_radar",
  "heterochromia",
  // Spells (8)
  "konami",
  "twinstar",
  "antigravity_spell",
  "matrix_rain",
  "sudo_rm",
  "http_404",
  "hello_world",
  "meow_chorus",
  "hakimi_mantra",
  "mygo_gravity",
  "jjk_domain",
  "rickroll_never",
  "log_meme_storm",
  // Play & Physics (7)
  "dizzy",
  "sky_high",
  "wall_bonk",
  "wand_master",
  "sugar_rush",
  "gourmet_cat",
  "long_stroll",
  // Theme Synergy (6)
  "midnight",
  "prism_trinity",
  "fog_dream",
  "size_shift",
  "orb_rebirth",
  "dock_home",
  "effort_flash",
  "effort_overclock",
  "effort_master",
  // Time & Cosmos (5)
  "lucky_jackpot",
  "pomo_zen",
  "dawn_chorus",
  "sunset_glow",
  "angel_clock",
  // Legends & Milestones (4)
  "combo_fever",
  "task_hero",
  "bond_contract",
  "grand_constellation",
  // AI Mascot Girls Universe (15)
  "deepseek_fish",
  "claude_ojou",
  "chatgpt_dragon",
  "minimax_conch",
  "wenxin_wheelchair",
  "glm_fennec",
  "qwen_lady",
  "kimi_moon",
  "doubao_sis",
  "hunyuan_penguin",
  "grok_rebel",
  "llama_alpaca",
  "mita_scholar",
  "coding_sisters",
  "ai_girls_party",
]);

let lastDetectedModelFamily = "";
let lastModelCameoAt = 0;
let lastEffortCameoAt = 0;
function classifyModelFamily(modelName) {
  const s = String(modelName || "").toLowerCase();
  if (!s) return "";
  if (/claude|sonnet|opus|haiku|anthropic/.test(s)) return "claude";
  if (/\bgpt\b|\bo[134]\b|openai/.test(s)) return "gpt";
  if (/gemini|carbon|neon|hydrogen|oxygen|helium|lithium/.test(s)) return "gemini";
  return "";
}
function normalizeEffortTier(raw) {
  const k = String(raw || "").trim().toLowerCase();
  if (!k) return "";
  if (k === "minimal" || k === "none" || k === "off" || k === "low") return "low";
  if (k === "medium" || k === "standard") return "medium";
  if (k === "high" || k === "thinking") return "high";
  if (k === "xhigh" || k === "extra" || k === "extra high") return "xhigh";
  if (k === "max" || k === "ultra") return "max";
  return "";
}
function classifyThinkingEffort(modelName, explicitHint = "") {
  const hinted = normalizeEffortTier(explicitHint);
  if (hinted) return hinted;
  const cleaned = String(modelName || "").replace(/\s*·\s*[^·]+$/, "").trim();
  if (!cleaned) return "";
  const paren = cleaned.match(
    /\((minimal|low|medium|standard|high|xhigh|extra(?:\s+high)?|max|ultra|thinking)(?:\s+thinking)?\)\s*$/i
  );
  if (paren) return normalizeEffortTier(paren[1]);
  const tail = cleaned.match(/\b(Minimal|Low|Medium|Standard|High|XHigh|Extra(?:\s+High)?|Max)\s*$/i);
  if (tail) return normalizeEffortTier(tail[1]);
  return "";
}
function stripThinkingEffortBase(modelName) {
  return String(modelName || "")
    .replace(/\s*·\s*[^·]+$/, "")
    .replace(
      /\s*\((minimal|low|medium|standard|high|xhigh|extra(?:\s+high)?|max|ultra|thinking)(?:\s+thinking)?\)\s*$/i,
      ""
    )
    .replace(/\s+\b(Minimal|Low|Medium|Standard|High|XHigh|Extra(?:\s+High)?|Max)\s*$/i, "")
    .trim()
    .toLowerCase();
}
const VALID_ACCS = new Set(["none", "halo", "crown", "glasses", "wings", "orbit"]);
const VALID_WORK_STATES = new Set(["idle", "think", "tool", "wait", "result", "success", "error"]);

function defaultPetCare() {
  return {
    exp: 0,
    starCoins: 40,
    hunger: 82,
    energy: 88,
    mood: 86,
    equippedAcc: "none",
    ownedAccs: ["none"],
    checkInDate: "",
    checkInStreak: 0,
    dailyDate: "",
    dailyPats: 0,
    dailyFeeds: 0,
    dailySpecial: 0,
    dailyClaimed: [],
    lastCareAt: Date.now(),
  };
}

function sanitizePetCare(raw, fallbackAff = 0) {
  const d = defaultPetCare();
  if (!raw || typeof raw !== "object") {
    d.exp = Math.max(0, Math.round(fallbackAff * 2));
    return d;
  }
  if (Number.isFinite(Number(raw.exp))) d.exp = Math.max(0, Math.round(Number(raw.exp)));
  if (Number.isFinite(Number(raw.starCoins))) d.starCoins = Math.max(0, Math.round(Number(raw.starCoins)));
  if (Number.isFinite(Number(raw.hunger))) d.hunger = Math.max(15, Math.min(100, Math.round(Number(raw.hunger))));
  if (Number.isFinite(Number(raw.energy))) d.energy = Math.max(10, Math.min(100, Math.round(Number(raw.energy))));
  if (Number.isFinite(Number(raw.mood))) d.mood = Math.max(20, Math.min(100, Math.round(Number(raw.mood))));
  if (VALID_ACCS.has(raw.equippedAcc)) d.equippedAcc = raw.equippedAcc;
  if (Array.isArray(raw.ownedAccs)) {
    const s = new Set(["none"]);
    for (const a of raw.ownedAccs) if (VALID_ACCS.has(a)) s.add(a);
    d.ownedAccs = [...s];
  }
  if (!d.ownedAccs.includes(d.equippedAcc)) d.equippedAcc = "none";
  if (typeof raw.checkInDate === "string") d.checkInDate = raw.checkInDate.slice(0, 16);
  if (Number.isFinite(Number(raw.checkInStreak))) d.checkInStreak = Math.max(0, Math.round(Number(raw.checkInStreak)));
  if (typeof raw.dailyDate === "string") d.dailyDate = raw.dailyDate.slice(0, 16);
  if (Number.isFinite(Number(raw.dailyPats))) d.dailyPats = Math.max(0, Math.round(Number(raw.dailyPats)));
  if (Number.isFinite(Number(raw.dailyFeeds))) d.dailyFeeds = Math.max(0, Math.round(Number(raw.dailyFeeds)));
  if (Number.isFinite(Number(raw.dailySpecial))) d.dailySpecial = Math.max(0, Math.round(Number(raw.dailySpecial)));
  if (Array.isArray(raw.dailyClaimed)) {
    d.dailyClaimed = [...new Set(raw.dailyClaimed.filter((x) => typeof x === "string").slice(0, 8))];
  }
  if (Number.isFinite(Number(raw.lastCareAt))) d.lastCareAt = Number(raw.lastCareAt);
  return d;
}

function bgScaleForBlur(blurPx) {
  const b = Number(blurPx) || 0;
  if (b <= 0) return 1;
  if (b <= 6) return 1.03;
  if (b <= 14) return 1.06;
  return 1.09;
}

function defaultQuotaConfig() {
  return {
    planName: "",
    apiUrl: "",
    apiKey: "",
    unit: "tokens",
    manualTotal: 0,
    manualRemain: 0,
  };
}

function sanitizeQuotaConfig(raw) {
  const d = defaultQuotaConfig();
  if (!raw || typeof raw !== "object") return d;
  if (typeof raw.planName === "string") d.planName = raw.planName.trim().slice(0, 48);
  if (typeof raw.apiUrl === "string") {
    const u = raw.apiUrl.trim().slice(0, 320);
    if (!u || /^https?:\/\//i.test(u)) d.apiUrl = u;
  }
  if (typeof raw.apiKey === "string") d.apiKey = raw.apiKey.trim().slice(0, 256);
  if (["tokens", "credits", "usd", "pct"].includes(raw.unit)) d.unit = raw.unit;
  if (Number.isFinite(Number(raw.manualTotal))) d.manualTotal = Math.max(0, Number(raw.manualTotal));
  if (Number.isFinite(Number(raw.manualRemain))) d.manualRemain = Math.max(0, Number(raw.manualRemain));
  return d;
}

function publicQuotaConfig(cfg) {
  const c = sanitizeQuotaConfig(cfg);
  return {
    planName: c.planName,
    apiUrl: c.apiUrl,
    hasApiKey: Boolean(c.apiKey),
    unit: c.unit,
    manualTotal: c.manualTotal,
    manualRemain: c.manualRemain,
  };
}

function loadPrefs() {
  const defaults = {
    bgEnabled: true,
    bgMode: "video",
    language: "zh-CN",
    customWallpaper: false,
    bgDim: 0.52,
    bgBlur: 0,
    themePreset: "crystal",
    textureEnabled: true,
    specularGlow: true,
    petVisible: true,
    boundToAgy: false,
    soundEnabled: true,
    showBubbles: true,
    autoStroll: false,
    sizePx: 240,
    affinity: 0,
    pats: 0,
    feeds: 0,
    unlockedEggs: [],
    totalEggsTriggered: 0,
    lastFortuneDate: "",
    lastFortuneText: "",
    care: defaultPetCare(),
    quotaConfig: defaultQuotaConfig(),
  };
  try {
    let j = null;
    const candidates = [PREFS_PATH, PREFS_BAK_PATH];
    let sawNonEmptyFile = false;
    for (const candidate of candidates) {
      try {
        if (!fs.existsSync(candidate)) continue;
        const raw = fs.readFileSync(candidate, "utf8").trim();
        if (!raw) continue;
        sawNonEmptyFile = true;
        j = JSON.parse(raw);
        if (j && typeof j === "object") break;
      } catch {
        j = null;
      }
    }
    if (!j && sawNonEmptyFile) {
      prefsLoadCorrupt = true;
      console.warn("[loop-companion] Warning: prefs.json failed to parse; will preserve corrupt backup before next save.");
    }
    if (j && typeof j === "object") {
      if (typeof j?.bgEnabled === "boolean") defaults.bgEnabled = j.bgEnabled;
      if (j?.bgMode === "video" || j?.bgMode === "image") defaults.bgMode = j.bgMode;
      if (DIM_LEVELS.includes(Number(j?.bgDim))) defaults.bgDim = Number(j.bgDim);
      if (BLUR_LEVELS.includes(Number(j?.bgBlur))) defaults.bgBlur = Number(j.bgBlur);
      if (THEME_PRESETS.includes(j?.themePreset)) defaults.themePreset = j.themePreset;
      if (typeof j?.textureEnabled === "boolean") defaults.textureEnabled = j.textureEnabled;
      if (typeof j?.specularGlow === "boolean") defaults.specularGlow = j.specularGlow;
      if (typeof j?.petVisible === "boolean") defaults.petVisible = j.petVisible;
      if (typeof j?.boundToAgy === "boolean") defaults.boundToAgy = j.boundToAgy;
      if (typeof j?.soundEnabled === "boolean") defaults.soundEnabled = j.soundEnabled;
      if (typeof j?.showBubbles === "boolean") defaults.showBubbles = j.showBubbles;
      if (typeof j?.autoStroll === "boolean") defaults.autoStroll = j.autoStroll;
      if (typeof j?.language === "string" && I18N.SUPPORTED_LANGS.includes(j.language)) defaults.language = j.language;
      if (typeof j?.customWallpaper === "boolean") defaults.customWallpaper = j.customWallpaper;
      if (Number.isFinite(Number(j?.sizePx))) {
        defaults.sizePx = Math.max(180, Math.min(340, Math.round(Number(j.sizePx))));
      }
      if (Number.isFinite(Number(j?.affinity))) defaults.affinity = Math.max(0, Math.round(Number(j.affinity)));
      if (Number.isFinite(Number(j?.pats))) defaults.pats = Math.max(0, Math.round(Number(j.pats)));
      if (Number.isFinite(Number(j?.feeds))) defaults.feeds = Math.max(0, Math.round(Number(j.feeds)));
      if (Array.isArray(j?.unlockedEggs)) {
        defaults.unlockedEggs = [...new Set(j.unlockedEggs.filter((id) => VALID_EGG_IDS.has(id)))];
      }
      if (Number.isFinite(Number(j?.totalEggsTriggered))) {
        defaults.totalEggsTriggered = Math.max(0, Math.round(Number(j.totalEggsTriggered)));
      }
      if (typeof j?.lastFortuneDate === "string") defaults.lastFortuneDate = j.lastFortuneDate.slice(0, 20);
      if (typeof j?.lastFortuneText === "string") defaults.lastFortuneText = j.lastFortuneText.slice(0, 120);
      defaults.care = sanitizePetCare(j?.care, defaults.affinity);
      defaults.quotaConfig = sanitizeQuotaConfig(j?.quotaConfig);
      if (j?.savedQuota && typeof j.savedQuota === "object") {
        defaults.savedQuota = {
          planName: typeof j.savedQuota.planName === "string" ? j.savedQuota.planName.slice(0, 48) : "",
          credits: typeof j.savedQuota.credits === "string" ? j.savedQuota.credits.slice(0, 48) : "",
          models: Array.isArray(j.savedQuota.models)
            ? j.savedQuota.models
                .filter((m) => m && typeof m.name === "string" && Number.isFinite(Number(m.pct)))
                .slice(0, 8)
                .map((m) => ({
                  name: m.name.slice(0, 44),
                  group: typeof m.group === "string" ? m.group.slice(0, 24) : "",
                  window: typeof m.window === "string" ? m.window.slice(0, 16) : "",
                  pct: Math.max(0, Math.min(100, Math.round(Number(m.pct)))),
                  reset: typeof m.reset === "string" ? m.reset.slice(0, 40) : "",
                }))
            : [],
          updatedAt: Number.isFinite(Number(j.savedQuota.updatedAt)) ? Number(j.savedQuota.updatedAt) : 0,
        };
      }
    }
  } catch {}
  return defaults;
}

function savePrefs(prefs) {
  const tmpPath = `${PREFS_PATH}.tmp-${process.pid}`;
  try {
    if (prefsLoadCorrupt && fs.existsSync(PREFS_PATH)) {
      prefsLoadCorrupt = false;
      try {
        fs.copyFileSync(PREFS_PATH, `${PREFS_PATH}.corrupt-${Date.now()}`);
      } catch {}
    }
    const serialized = JSON.stringify(prefs, null, 2);
    fs.writeFileSync(tmpPath, serialized, "utf8");
    try {
      fs.copyFileSync(tmpPath, PREFS_BAK_PATH);
    } catch {}
    try {
      fs.renameSync(tmpPath, PREFS_PATH);
    } catch {
      fs.copyFileSync(tmpPath, PREFS_PATH);
      try { fs.unlinkSync(tmpPath); } catch {}
    }
  } catch {
    try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch {}
  }
}

function publicPrefs(prefs) {
  return {
    ...prefs,
    quotaConfig: publicQuotaConfig(prefs?.quotaConfig),
  };
}

let currentPrefs = loadPrefs();
let currentWorkState = "idle";
let cdpConnected = false;
let panelIsOpen = false;
let lastDomWorkAt = 0;
let lastTransientState = "";
let lastTransientAt = 0;
let transientResetTimer = null;
const domWindowStates = new Map();
const windowModelFamilies = new Map();
const windowModelStates = new Map();
const seenThinkingEfforts = new Set();
const sseClients = new Set();
let activeServer = null;
const RELAUNCH_SCRIPT_PATH = path.join(BASE_DIR, "relaunch-antigravity-themed.mjs");

// --- GitHub Release Auto-Checker & Zip Overwrite Updater ---
const localVersionMeta = readLocalVersionMeta(VERSION_JSON_PATH, VERSION);
const updateRuntime = {
  checking: false,
  installing: false,
  hasUpdate: false,
  currentVersion: VERSION,
  remoteVersion: localVersionMeta.version || VERSION,
  zipUrl: localVersionMeta.zipUrl || "",
  notes: localVersionMeta.notes || {},
  stage: "idle",
  progressPct: 0,
  checkedAt: 0,
  error: "",
  installedVersion: "",
};

function publicUpdateStatus() {
  return {
    checking: updateRuntime.checking,
    installing: updateRuntime.installing,
    hasUpdate: updateRuntime.hasUpdate,
    currentVersion: updateRuntime.currentVersion,
    remoteVersion: updateRuntime.remoteVersion,
    notes: updateRuntime.notes,
    stage: updateRuntime.stage,
    progressPct: updateRuntime.progressPct,
    checkedAt: updateRuntime.checkedAt,
    error: updateRuntime.error,
    installedVersion: updateRuntime.installedVersion,
  };
}

function emitUpdateStatus() {
  broadcastEvent("update-status", publicUpdateStatus());
}

async function checkForUpdates({ manual = false } = {}) {
  if (updateRuntime.installing) return publicUpdateStatus();
  if (updateRuntime.checking) return publicUpdateStatus();
  updateRuntime.checking = true;
  updateRuntime.error = "";
  if (manual) {
    updateRuntime.stage = "checking";
    emitUpdateStatus();
  }
  try {
    const res = await checkRemoteVersion({
      currentVersion: VERSION,
      defaultZipUrl: localVersionMeta.zipUrl || undefined,
      userAgent: `antigravity-hakimi-theme/${VERSION}`,
    });
    updateRuntime.remoteVersion = res.remoteVersion;
    updateRuntime.hasUpdate = res.hasUpdate;
    updateRuntime.zipUrl = res.zipUrl || updateRuntime.zipUrl;
    updateRuntime.notes = res.notes && Object.keys(res.notes).length ? res.notes : updateRuntime.notes;
    updateRuntime.checkedAt = res.checkedAt;
    updateRuntime.stage = res.hasUpdate ? "available" : "up_to_date";
    updateRuntime.error = "";
  } catch (err) {
    updateRuntime.error = String(err?.message || err);
    updateRuntime.stage = "error";
    updateRuntime.checkedAt = Date.now();
  } finally {
    updateRuntime.checking = false;
    emitUpdateStatus();
  }
  return publicUpdateStatus();
}

function restartCompanionAndPet() {
  for (const client of sseClients) {
    try { client.destroy(); } catch {}
  }
  sseClients.clear();
  try {
    activeServer?.close?.();
  } catch {}
  const loopJs = path.join(BASE_DIR, "loop-companion.mjs");
  if (IS_MAC) {
    const uid = typeof process.getuid === "function" ? process.getuid() : "";
    const loopPlist = "com.era.gemini-hakimi-loop";
    const petPlist = "com.era.gemini-hakimi-pet";
    const petKill = `/usr/bin/pkill -f "/usr/bin/osascript -l JavaScript ${PET_SCRIPT_PATH}" >/dev/null 2>&1 || true`;
    const cmd =
      uid !== ""
        ? `sleep 0.4; if launchctl print gui/${uid}/${loopPlist} >/dev/null 2>&1; then launchctl kickstart -k gui/${uid}/${loopPlist}; sleep 0.45; launchctl kickstart -k gui/${uid}/${petPlist} >/dev/null 2>&1 || (${petKill}); else ${petKill}; nohup "${process.execPath}" "${loopJs}" >/dev/null 2>&1 & fi`
        : `sleep 0.4; ${petKill}; nohup "${process.execPath}" "${loopJs}" >/dev/null 2>&1 &`;
    const child = spawn("/bin/sh", ["-c", cmd], { detached: true, stdio: "ignore" });
    child.unref();
    setTimeout(() => process.exit(0), 200);
    return;
  }
  if (IS_WIN) {
    const nodeEsc = process.execPath.replace(/'/g, "''");
    const loopEsc = loopJs.replace(/'/g, "''");
    const baseEsc = BASE_DIR.replace(/'/g, "''");
    const psScript = `Start-Sleep -Milliseconds 650; Get-Process -Name 'floating-pet-win' -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue; Start-Sleep -Milliseconds 250; Start-Process -FilePath '${nodeEsc}' -ArgumentList '"${loopEsc}"' -WorkingDirectory '${baseEsc}' -WindowStyle Hidden`;
    const child = spawn("powershell.exe", ["-NoProfile", "-WindowStyle", "Hidden", "-Command", psScript], {
      detached: true,
      stdio: "ignore",
      windowsHide: true,
    });
    child.unref();
    setTimeout(() => process.exit(0), 200);
    return;
  }
  const shCmd = `sleep 0.45; nohup "${process.execPath}" "${loopJs}" >/dev/null 2>&1 &`;
  const child = spawn("/bin/sh", ["-c", shCmd], { detached: true, stdio: "ignore" });
  child.unref();
  setTimeout(() => process.exit(0), 200);
}

async function applyGitHubUpdate() {
  if (updateRuntime.installing) {
    return { ok: true, alreadyInstalling: true, status: publicUpdateStatus() };
  }
  updateRuntime.installing = true;
  updateRuntime.error = "";
  updateRuntime.progressPct = 2;
  updateRuntime.stage = "checking";
  emitUpdateStatus();

  try {
    if (!updateRuntime.zipUrl || !updateRuntime.hasUpdate) {
      const checkRes = await checkRemoteVersion({
        currentVersion: VERSION,
        defaultZipUrl: localVersionMeta.zipUrl || undefined,
        userAgent: `antigravity-hakimi-theme/${VERSION}`,
      });
      updateRuntime.remoteVersion = checkRes.remoteVersion;
      updateRuntime.zipUrl = checkRes.zipUrl || updateRuntime.zipUrl;
      updateRuntime.notes = checkRes.notes || updateRuntime.notes;
      updateRuntime.checkedAt = checkRes.checkedAt;
    }
    if (IS_WIN) {
      // Unlock floating-pet-win.exe / WebView2Loader.dll before overwriting tree on Windows
      try {
        await execFileAsync(
          "powershell.exe",
          [
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            "Get-Process -Name 'floating-pet-win' -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue; Start-Sleep -Milliseconds 300",
          ],
          { windowsHide: true, timeout: 4000 }
        );
      } catch {}
    }
    const targetZip = updateRuntime.zipUrl || "https://github.com/hillarybeasley8876-dot/antigravity-hakimi-theme/archive/refs/heads/main.zip";
    const result = await applyUpdateFromUrl({
      zipUrl: targetZip,
      targetRoot: THEME_ROOT,
      preserveCustomWallpaper: Boolean(currentPrefs.customWallpaper),
      versionJsonPath: VERSION_JSON_PATH,
      userAgent: `antigravity-hakimi-theme/${VERSION}`,
      onStage: (patch) => {
        Object.assign(updateRuntime, patch);
        emitUpdateStatus();
      },
    });
    updateRuntime.installedVersion = result.installedVersion || updateRuntime.remoteVersion || VERSION;
    updateRuntime.hasUpdate = false;
    updateRuntime.stage = "restarting";
    updateRuntime.progressPct = 100;
    emitUpdateStatus();
    setTimeout(() => {
      restartCompanionAndPet();
    }, 360);
    return { ok: true, installedVersion: updateRuntime.installedVersion, status: publicUpdateStatus() };
  } catch (err) {
    updateRuntime.installing = false;
    updateRuntime.stage = "error";
    updateRuntime.error = String(err?.message || err);
    emitUpdateStatus();
    throw err;
  }
}

// --- Token Plan & Model Quota Engine (Antigravity UI auto-sync + Custom API + Local Session Stats) ---
const quotaRuntime = {
  activeModel: "",
  antigravity: {
    planName: currentPrefs.savedQuota?.planName || "",
    credits: currentPrefs.savedQuota?.credits || "",
    models: Array.isArray(currentPrefs.savedQuota?.models) ? currentPrefs.savedQuota.models : [],
    updatedAt: currentPrefs.savedQuota?.updatedAt || 0,
  },
  customApi: {
    ok: false,
    remaining: null,
    total: null,
    used: null,
    percent: null,
    currency: "",
    resetText: "",
    planName: "",
    error: "",
    updatedAt: 0,
  },
  todayStats: {
    dateKey: "",
    conversations: 0,
    turns: 0,
    updatedAt: 0,
  },
};

function formatCompactNum(val, unit = "tokens") {
  const n = Number(val);
  if (!Number.isFinite(n)) return "";
  if (unit === "usd" || unit === "$") return `$${n >= 100 ? n.toFixed(1) : n.toFixed(2)}`;
  if (unit === "cny" || unit === "¥") return `¥${n >= 100 ? n.toFixed(1) : n.toFixed(2)}`;
  if (unit === "pct") return `${Math.round(n)}%`;
  const abs = Math.abs(n);
  if (abs >= 1e9) return `${(n / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `${(n / 1e6).toFixed(2)}M`;
  if (abs >= 1e3) return `${(n / 1e3).toFixed(1)}K`;
  return String(Math.round(n));
}

function computeTodaySessionStats() {
  const now = Date.now();
  const d = new Date();
  const todayKey = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  if (quotaRuntime.todayStats.dateKey === todayKey && now - quotaRuntime.todayStats.updatedAt < 30000) {
    return quotaRuntime.todayStats;
  }
  const startOfDay = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  let conversations = 0;
  let turns = 0;
  try {
    if (fs.existsSync(BRAIN_DIR)) {
      const dirs = fs.readdirSync(BRAIN_DIR);
      for (const name of dirs) {
        const tp = path.join(BRAIN_DIR, name, ".system_generated", "logs", "transcript.jsonl");
        try {
          const st = fs.statSync(tp);
          if (st.mtimeMs < startOfDay) continue;
          conversations += 1;
          // Lightweight turn count without blocking event loop on huge logs
          if (st.size <= 1024 * 1024) {
            const raw = fs.readFileSync(tp, "utf8");
            const matches = raw.match(/"type"\s*:\s*"USER_INPUT"/g);
            turns += matches ? matches.length : 1;
          } else {
            turns += Math.max(1, Math.round(st.size / 18000));
          }
        } catch {}
      }
    }
  } catch {}
  quotaRuntime.todayStats = { dateKey: todayKey, conversations, turns, updatedAt: now };
  return quotaRuntime.todayStats;
}

function parseGenericQuotaJson(json, fallbackUnit = "tokens") {
  const root = json?.data && typeof json.data === "object" && !Array.isArray(json.data) ? json.data : json;
  if (!root || typeof root !== "object") return null;

  const pickNum = (...keys) => {
    for (const k of keys) {
      const v = root[k];
      if (v !== undefined && v !== null && v !== "" && Number.isFinite(Number(v))) return Number(v);
    }
    return null;
  };
  const pickStr = (...keys) => {
    for (const k of keys) {
      if (typeof root[k] === "string" && root[k].trim()) return root[k].trim();
    }
    return "";
  };

  let remaining = pickNum(
    "remaining",
    "remaining_tokens",
    "remain_quota",
    "remaining_quota",
    "credits_remaining",
    "total_available",
    "balance",
    "quota"
  );
  let total = pickNum(
    "total",
    "total_tokens",
    "total_quota",
    "quota_limit",
    "limit",
    "credits_total",
    "total_granted",
    "hard_limit_usd"
  );
  let used = pickNum("used", "used_tokens", "used_quota", "total_used", "credits_used");
  let percent = pickNum("remaining_percent", "remain_percent", "percent_remaining", "percentage", "percent");

  // NewAPI / OneAPI convention: quota is integer units (500000 = $1) when quota & used_quota both exist
  if (root.quota !== undefined && root.used_quota !== undefined && total === null) {
    const q = Number(root.quota);
    const u = Number(root.used_quota);
    if (Number.isFinite(q) && Number.isFinite(u) && q >= 0 && u >= 0) {
      remaining = q;
      used = u;
      total = q + u;
    }
  }
  if (remaining === null && total !== null && used !== null) {
    remaining = Math.max(0, total - used);
  }
  if (total === null && remaining !== null && used !== null && remaining + used > 0) {
    total = remaining + used;
  }
  if (percent === null && remaining !== null && total !== null && total > 0) {
    percent = Math.max(0, Math.min(100, Math.round((remaining / total) * 100)));
  } else if (percent !== null && percent <= 1 && percent >= 0 && !String(root.percent || "").includes("%")) {
    percent = Math.round(percent * 100);
  } else if (percent !== null) {
    percent = Math.max(0, Math.min(100, Math.round(percent)));
  }

  const currency = pickStr("currency", "unit") || fallbackUnit;
  const resetText = pickStr("reset_text", "resetText", "reset_at", "resetAt", "next_reset", "expires_at");
  const planName = pickStr("plan", "plan_name", "planName", "tier", "group", "name");

  if (remaining === null && percent === null) return null;
  return { remaining, total, used, percent, currency, resetText, planName };
}

let customQuotaInFlight = null;
async function refreshCustomQuotaIfNeeded(force = false) {
  const cfg = sanitizeQuotaConfig(currentPrefs.quotaConfig);
  if (!cfg.apiUrl) return null;
  const now = Date.now();
  if (!force && quotaRuntime.customApi.updatedAt > 0 && now - quotaRuntime.customApi.updatedAt < 15000) {
    return quotaRuntime.customApi;
  }
  if (customQuotaInFlight) return customQuotaInFlight;
  customQuotaInFlight = (async () => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      const headers = { Accept: "application/json" };
      if (cfg.apiKey) headers.Authorization = cfg.apiKey.startsWith("Bearer ") ? cfg.apiKey : `Bearer ${cfg.apiKey}`;
      const res = await fetch(cfg.apiUrl, { headers, signal: controller.signal });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      const parsed = parseGenericQuotaJson(data, cfg.unit);
      if (!parsed) throw new Error("无法识别额度字段");
      quotaRuntime.customApi = {
        ok: true,
        ...parsed,
        planName: cfg.planName || parsed.planName || "Token 套餐",
        error: "",
        updatedAt: Date.now(),
      };
    } catch (err) {
      quotaRuntime.customApi = {
        ...quotaRuntime.customApi,
        ok: false,
        error: String(err?.message || err).slice(0, 80),
        updatedAt: Date.now(),
      };
    } finally {
      clearTimeout(timer);
    }
    return quotaRuntime.customApi;
  })();
  try {
    return await customQuotaInFlight;
  } finally {
    customQuotaInFlight = null;
  }
}

function translateQuotaReset(raw, lang) {
  const s = String(raw || "").trim();
  if (!s || lang === "zh-CN") return s;
  if (lang === "zh-TW") return I18N.toTradZh(s);
  const dm = s.match(/(\d+)\s*(?:天|d)/i);
  const hm = s.match(/(\d+)\s*(?:小时|小時|h)/i);
  const mm = s.match(/(\d+)\s*(?:分钟|分|m)/i);
  const parts = [];
  if (lang === "en") {
    if (dm) parts.push(`${dm[1]}d`);
    if (hm) parts.push(`${hm[1]}h`);
    if (mm) parts.push(`${mm[1]}m`);
    return parts.length ? `Resets in ${parts.join(" ")}` : s;
  }
  if (lang === "ja") {
    if (dm) parts.push(`${dm[1]}日`);
    if (hm) parts.push(`${hm[1]}時間`);
    if (mm) parts.push(`${mm[1]}分`);
    return parts.length ? `${parts.join("")}後に更新` : s;
  }
  if (lang === "ko") {
    if (dm) parts.push(`${dm[1]}일`);
    if (hm) parts.push(`${hm[1]}시간`);
    if (mm) parts.push(`${mm[1]}분`);
    return parts.length ? `${parts.join(" ")} 후 초기화` : s;
  }
  return s;
}

function localizeQuotaModels(models, lang) {
  if (!Array.isArray(models) || models.length === 0) return [];
  const winWeekly = I18N.t(lang, "quotaSrv.weekly");
  const winMap = {
    "zh-CN": { weekly: "周额度", h5: "5h额度" },
    "zh-TW": { weekly: "週額度", h5: "5h額度" },
    en: { weekly: "Weekly", h5: "5h" },
    ja: { weekly: "週間枠", h5: "5時間" },
    ko: { weekly: "주간 한도", h5: "5시간" },
  }[lang] || { weekly: winWeekly, h5: "5h" };
  return models.map((m) => {
    let name = String(m.name || "");
    if (m.window === "weekly" || /周额度/i.test(name)) {
      name = name.replace(/周额度/g, winMap.weekly);
    }
    if (m.window === "5h" || /5h额度/i.test(name)) {
      name = name.replace(/5h额度/g, winMap.h5);
    }
    return {
      ...m,
      name: lang === "zh-TW" ? I18N.toTradZh(name) : name,
      reset: translateQuotaReset(m.reset, lang),
    };
  });
}

function buildQuotaPayload() {
  const lang = I18N.SUPPORTED_LANGS.includes(currentPrefs.language) ? currentPrefs.language : "zh-CN";
  const qt = (k, vars) => I18N.t(lang, `quotaSrv.${k}`, vars);
  const cfg = sanitizeQuotaConfig(currentPrefs.quotaConfig);
  const today = computeTodaySessionStats();
  const activeModel = quotaRuntime.activeModel || "";
  const shortModel = activeModel.replace(/\s+(Extra High|High|Medium|Low)$/i, "").trim();

  // Priority 1: Custom Token API
  if (cfg.apiUrl && quotaRuntime.customApi.ok) {
    const c = quotaRuntime.customApi;
    const plan = cfg.planName || c.planName || qt("planToken");
    const unit = c.currency || cfg.unit || "tokens";
    const pct = Number.isFinite(c.percent) ? c.percent : null;
    const remStr = c.remaining !== null ? formatCompactNum(c.remaining, unit) : "";
    const totStr = c.total !== null && c.total > 0 ? formatCompactNum(c.total, unit) : "";
    const numPart = remStr && totStr ? `${remStr} / ${totStr}` : remStr || (pct !== null ? `${pct}%` : "");
    const headline =
      pct !== null
        ? `${plan} ${qt("remain")} ${pct}%${numPart && numPart !== `${pct}%` ? ` · ${numPart}` : ""}`
        : `${plan} ${qt("remain")} ${numPart}`;
    const subParts = [];
    if (shortModel) subParts.push(shortModel);
    if (c.resetText) subParts.push(`${qt("refreshPrefix")} ${c.resetText}`);
    return {
      source: "custom_api",
      planName: plan,
      activeModel,
      remainingPct: pct,
      headline,
      subline: subParts.join(" · ") || qt("syncedCustom"),
      models: localizeQuotaModels(quotaRuntime.antigravity.models || [], lang),
      credits: quotaRuntime.antigravity.credits || "",
      todayConversations: today.conversations,
      todayTurns: today.turns,
      hasCustomApi: true,
      apiError: "",
      updatedAt: c.updatedAt,
    };
  }

  // Priority 2: Antigravity live synced model quota (from Settings -> Models)
  const agy = quotaRuntime.antigravity;
  if (agy.models.length > 0 || agy.credits) {
    const plan = cfg.planName || agy.planName || qt("planAgy");
    const isClaudeActive = /claude|gpt|opus|sonnet/i.test(shortModel);
    const findItem = (grpRe, win) =>
      agy.models.find((m) => grpRe.test(m.group || m.name) && (m.window === win || (win === "5h" ? /5h|5小时/i.test(m.name) : /周|weekly/i.test(m.name))));

    const gem5h = findItem(/gemini/i, "5h");
    const gemWk = findItem(/gemini/i, "weekly");
    const cl5h = findItem(/claude|gpt/i, "5h");
    const clWk = findItem(/claude|gpt/i, "weekly");

    let primary = (isClaudeActive ? cl5h || clWk : gem5h || gemWk) || agy.models[0] || null;
    const pct = primary && typeof primary.pct === "number" && Number.isFinite(primary.pct) ? primary.pct : null;
    const localizedModels = localizeQuotaModels(agy.models, lang);

    const headParts = [];
    if (gem5h || gemWk) {
      const p = [];
      if (gem5h) p.push(`5h ${gem5h.pct}%`);
      if (gemWk) p.push(`${qt("weekly")} ${gemWk.pct}%`);
      headParts.push(`Gemini ${p.join(" · ")}`);
    }
    if (cl5h || clWk) {
      const p = [];
      if (cl5h) p.push(`5h ${cl5h.pct}%`);
      if (clWk) p.push(`${qt("weekly")} ${clWk.pct}%`);
      headParts.push(`Claude/GPT ${p.join(" · ")}`);
    }
    const headline =
      headParts.length > 0
        ? headParts.join(" | ")
        : pct !== null
          ? `${plan} · ${localizedModels[0]?.name || primary.name} ${qt("remain")} ${pct}%`
          : `${plan} · AI Credits ${agy.credits}`;

    const subParts = [];
    const active5h = isClaudeActive ? cl5h || gem5h : gem5h || cl5h;
    const activeWk = isClaudeActive ? clWk || gemWk : gemWk || clWk;
    if (active5h?.reset) subParts.push(`5h ${translateQuotaReset(active5h.reset, lang)}`);
    if (activeWk?.reset) subParts.push(`${qt("weekly")} ${translateQuotaReset(activeWk.reset, lang)}`);
    if (agy.credits) subParts.push(`Credits: ${agy.credits}`);
    return {
      source: "antigravity",
      planName: plan,
      activeModel,
      remainingPct: pct,
      headline,
      subline: subParts.join(" · ") || (shortModel ? qt("curModel", { m: shortModel }) : qt("syncedAgy")),
      models: localizedModels,
      credits: agy.credits,
      todayConversations: today.conversations,
      todayTurns: today.turns,
      hasCustomApi: Boolean(cfg.apiUrl),
      apiError: cfg.apiUrl && !quotaRuntime.customApi.ok ? quotaRuntime.customApi.error : "",
      updatedAt: agy.updatedAt,
    };
  }

  // Priority 3: Manual local Token plan budget
  if (cfg.manualTotal > 0) {
    const remain = Math.max(0, Math.min(cfg.manualTotal, cfg.manualRemain));
    const pct = Math.max(0, Math.min(100, Math.round((remain / cfg.manualTotal) * 100)));
    const plan = cfg.planName || qt("planToken");
    const remStr = formatCompactNum(remain, cfg.unit);
    const totStr = formatCompactNum(cfg.manualTotal, cfg.unit);
    return {
      source: "manual",
      planName: plan,
      activeModel,
      remainingPct: pct,
      headline: `${plan} ${qt("remain")} ${pct}% · ${remStr} / ${totStr}`,
      subline: shortModel ? `${shortModel} · ${qt("todayTurns", { n: today.turns })}` : qt("todayConv", { c: today.conversations, t: today.turns }),
      models: [],
      credits: "",
      todayConversations: today.conversations,
      todayTurns: today.turns,
      hasCustomApi: Boolean(cfg.apiUrl),
      apiError: cfg.apiUrl && !quotaRuntime.customApi.ok ? quotaRuntime.customApi.error : "",
      updatedAt: Date.now(),
    };
  }

  // Priority 4: Live local session & active model fallback (prompts 1-click sync!)
  const modelLabel = shortModel || "Antigravity";
  return {
    source: "session",
    planName: cfg.planName || qt("planAgy"),
    activeModel,
    remainingPct: null,
    headline: qt("clickSync", { m: modelLabel, t: today.turns }),
    subline:
      cfg.apiUrl && quotaRuntime.customApi.error
        ? qt("customErr", { e: quotaRuntime.customApi.error })
        : qt("openModels", { c: today.conversations }),
    models: [],
    credits: "",
    todayConversations: today.conversations,
    todayTurns: today.turns,
    hasCustomApi: Boolean(cfg.apiUrl),
    apiError: cfg.apiUrl && !quotaRuntime.customApi.ok ? quotaRuntime.customApi.error : "",
    updatedAt: today.updatedAt || Date.now(),
  };
}

function setCdpConnected(nextVal) {
  const next = Boolean(nextVal);
  if (next === cdpConnected) return;
  cdpConnected = next;
  broadcastEvent("cdp-status", { connected: cdpConnected });
}

function broadcastEvent(eventName, payload) {
  const chunk = `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const client of sseClients) {
    try {
      client.write(chunk);
    } catch {
      sseClients.delete(client);
    }
  }
}

const WORK_STATE_PRIORITY = {
  wait: 5,
  tool: 4,
  think: 3,
  result: 2,
  idle: 0,
};

function pruneAndPickDomWorkState(now) {
  let bestState = "";
  let bestPrio = 0;
  for (const [wid, entry] of domWindowStates.entries()) {
    if (now - entry.updatedAt > 6500) {
      domWindowStates.delete(wid);
      continue;
    }
    const p = WORK_STATE_PRIORITY[entry.state] || 0;
    if (p > bestPrio) {
      bestPrio = p;
      bestState = entry.state;
    }
  }
  return bestState;
}

function setWorkState(nextState, source = "api", windowId = "") {
  if (!VALID_WORK_STATES.has(nextState)) return;
  const now = Date.now();
  let resolvedState = nextState;

  if (source === "dom") {
    const wid = typeof windowId === "string" && windowId ? windowId.slice(0, 40) : "default";
    if (nextState === "idle") {
      domWindowStates.delete(wid);
      const otherActive = pruneAndPickDomWorkState(now);
      if (otherActive) resolvedState = otherActive;
    } else if (nextState === "success" || nextState === "error") {
      domWindowStates.delete(wid);
      lastDomWorkAt = now;
      const otherActive = pruneAndPickDomWorkState(now);
      if (otherActive) resolvedState = otherActive;
    } else {
      domWindowStates.set(wid, { state: nextState, updatedAt: now });
      lastDomWorkAt = now;
      resolvedState = pruneAndPickDomWorkState(now) || nextState;
    }
  } else if (source === "transcript") {
    if (now - lastDomWorkAt < 12000) return;
    if (pruneAndPickDomWorkState(now)) return;
  }

  const isTransient = resolvedState === "success" || resolvedState === "error";
  if (isTransient) {
    if (resolvedState === lastTransientState && now - lastTransientAt < 2800) {
      return;
    }
    lastTransientState = resolvedState;
    lastTransientAt = now;
  } else if (resolvedState === currentWorkState) {
    return;
  }

  currentWorkState = resolvedState;
  broadcastEvent("work-state", { state: currentWorkState, source, ts: now });

  if (transientResetTimer) {
    clearTimeout(transientResetTimer);
    transientResetTimer = null;
  }
  if (isTransient) {
    transientResetTimer = setTimeout(() => {
      transientResetTimer = null;
      if (currentWorkState === "success" || currentWorkState === "error") {
        const otherActive = pruneAndPickDomWorkState(Date.now());
        currentWorkState = otherActive || "idle";
        broadcastEvent("work-state", { state: currentWorkState, source: "auto-reset", ts: Date.now() });
      }
    }, 8500);
  }
}

async function ensureWindowsPetBinaryBuilt() {
  if (!IS_WIN) return false;
  let needBuild = !fs.existsSync(PET_WIN_EXE_PATH);
  if (!needBuild && fs.existsSync(PET_WIN_SRC_PATH)) {
    try {
      needBuild = fs.statSync(PET_WIN_SRC_PATH).mtimeMs > fs.statSync(PET_WIN_EXE_PATH).mtimeMs + 1000;
    } catch {}
  }
  if (!needBuild) return true;
  if (!fs.existsSync(PET_WIN_SRC_PATH)) return false;
  const csc = findWindowsCscPath();
  if (!csc) return fs.existsSync(PET_WIN_EXE_PATH);

  const tmpExe = PET_WIN_EXE_PATH + ".tmp.exe";
  try {
    console.log("[loop-companion] Compiling floating-pet-win.cs via built-in csc.exe...");
    await execFileAsync(
      csc,
      [
        "/nologo",
        "/optimize+",
        "/platform:x64",
        "/target:winexe",
        "/r:System.dll",
        "/r:System.Windows.Forms.dll",
        "/r:System.Drawing.dll",
        "/r:System.Web.Extensions.dll",
        `/out:${tmpExe}`,
        PET_WIN_SRC_PATH,
      ],
      { windowsHide: true, timeout: 30000 }
    );
    try {
      fs.renameSync(tmpExe, PET_WIN_EXE_PATH);
    } catch {
      fs.copyFileSync(tmpExe, PET_WIN_EXE_PATH);
      try { fs.unlinkSync(tmpExe); } catch {}
    }
    console.log("[loop-companion] Built floating-pet-win.exe ready.");
    return true;
  } catch (err) {
    try { fs.unlinkSync(tmpExe); } catch {}
    console.error("[loop-companion] Failed to compile floating-pet-win.cs:", err?.stderr || err?.stdout || err?.message || err);
    return fs.existsSync(PET_WIN_EXE_PATH);
  }
}

function escapeRegExp(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

let winPetLaunchInFlight = null;
async function stopStrayNativePetForEmbeddedMode() {
  if (EXPLICIT_PET_MODE !== "embedded") return;
  if (IS_MAC) {
    try {
      await execFileAsync("/usr/bin/pkill", ["-f", `^/usr/bin/osascript -l JavaScript ${escapeRegExp(PET_SCRIPT_PATH)}$`]);
    } catch {}
  } else if (IS_WIN) {
    try {
      await execFileAsync("taskkill.exe", ["/F", "/IM", "floating-pet-win.exe"], { windowsHide: true, timeout: 3000 });
    } catch {}
  }
}

async function ensureFloatingPetRunning() {
  if (USE_EMBEDDED_PET) {
    await stopStrayNativePetForEmbeddedMode();
    return true;
  }
  if (IS_MAC) {
    const pgrepPattern = `^/usr/bin/osascript -l JavaScript ${escapeRegExp(PET_SCRIPT_PATH)}$`;
    try {
      const { stdout } = await execFileAsync("pgrep", ["-f", pgrepPattern]);
      if (stdout.trim()) return true;
    } catch {}
    try {
      const logFd = fs.openSync(PET_LOG_PATH, "a");
      const child = spawn("/usr/bin/osascript", ["-l", "JavaScript", PET_SCRIPT_PATH], {
        detached: true,
        stdio: ["ignore", logFd, logFd],
      });
      child.unref();
      fs.closeSync(logFd);
      console.log(`[loop-companion] Spawned floating-pet.js (pid=${child.pid})`);
      return true;
    } catch (err) {
      console.error("[loop-companion] Failed to spawn floating-pet.js:", err?.message || err);
      return false;
    }
  }
  if (IS_WIN) {
    if (winPetLaunchInFlight) return winPetLaunchInFlight;
    winPetLaunchInFlight = (async () => {
      try {
        const { stdout } = await execFileAsync(
          "tasklist.exe",
          ["/FI", "IMAGENAME eq floating-pet-win.exe", "/NH"],
          { windowsHide: true, timeout: 3000 }
        );
        if (/floating-pet-win\.exe/i.test(stdout)) return true;
      } catch {}

      const built = await ensureWindowsPetBinaryBuilt();
      if (!built || !fs.existsSync(PET_WIN_EXE_PATH)) {
        if (EXPLICIT_PET_MODE !== "native") {
          console.warn("[loop-companion] Windows native pet host unavailable; falling back to embedded pet mode.");
          USE_EMBEDDED_PET = true;
        }
        return false;
      }

      try {
        const child = spawn(
          PET_WIN_EXE_PATH,
          ["--port", String(PORT), "--base-dir", BASE_DIR, "--companion-pid", String(process.pid)],
          {
            detached: true,
            stdio: "ignore",
            windowsHide: false,
            cwd: BASE_DIR,
          }
        );
        child.unref();
        console.log(`[loop-companion] Spawned floating-pet-win.exe (pid=${child.pid})`);
        return true;
      } catch (err) {
        console.error("[loop-companion] Failed to spawn floating-pet-win.exe:", err?.message || err);
        if (EXPLICIT_PET_MODE !== "native") USE_EMBEDDED_PET = true;
        return false;
      }
    })();
    try {
      return await winPetLaunchInFlight;
    } finally {
      winPetLaunchInFlight = null;
    }
  }
  return true;
}

function readJsonBody(req) {
  return new Promise((resolve) => {
    let raw = "";
    req.on("data", (chunk) => {
      raw += chunk;
      if (raw.length > 32768) raw = raw.slice(0, 32768);
    });
    req.on("end", () => {
      if (!raw.trim()) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        resolve({});
      }
    });
    req.on("error", () => resolve({}));
  });
}

function serveFileWithRange(req, res, filePath, contentType) {
  if (!fs.existsSync(filePath)) {
    res.writeHead(404);
    res.end("Missing asset");
    return;
  }

  const stat = fs.statSync(filePath);
  const total = stat.size;
  const range = req.headers.range;

  if (req.method === "HEAD") {
    res.writeHead(200, {
      "Content-Type": contentType,
      "Content-Length": total,
      "Accept-Ranges": "bytes",
    });
    res.end();
    return;
  }

  if (range) {
    const m = range.match(/bytes=(\d+)-(\d*)/);
    if (m) {
      const start = Number(m[1]);
      const end = m[2] ? Math.min(Number(m[2]), total - 1) : total - 1;
      if (start >= total || start > end) {
        res.writeHead(416, { "Content-Range": `bytes */${total}` });
        res.end();
        return;
      }
      res.writeHead(206, {
        "Content-Type": contentType,
        "Content-Range": `bytes ${start}-${end}/${total}`,
        "Content-Length": end - start + 1,
        "Accept-Ranges": "bytes",
      });
      fs.createReadStream(filePath, { start, end }).pipe(res);
      return;
    }
  }

  res.writeHead(200, {
    "Content-Type": contentType,
    "Content-Length": total,
    "Accept-Ranges": "bytes",
  });
  fs.createReadStream(filePath).pipe(res);
}

async function evalInAllAppTargets(expression) {
  if (verifiedTargetMap.size > 0) {
    let pushed = 0;
    for (const wsUrl of verifiedTargetMap.keys()) {
      try {
        await cdpSend(wsUrl, [
          {
            method: "Runtime.evaluate",
            params: { expression, returnByValue: true },
          },
        ]);
        pushed++;
      } catch {
        verifiedTargetMap.delete(wsUrl);
      }
    }
    if (pushed > 0) return;
  }
  const ports = await getCandidatePorts();
  for (const port of ports) {
    const targets = await listTargets(port);
    const appTargets = findAppTargets(targets);
    if (appTargets.length === 0) continue;
    let pushed = 0;
    for (const target of appTargets) {
      if (!verifiedTargetMap.has(target.webSocketDebuggerUrl)) continue;
      try {
        await cdpSend(target.webSocketDebuggerUrl, [
          {
            method: "Runtime.evaluate",
            params: { expression, returnByValue: true },
          },
        ]);
        pushed++;
      } catch {}
    }
    if (pushed > 0) return;
  }
}

async function pushBgDimToAntigravity(bgDim) {
  await evalInAllAppTargets(
    `document.documentElement.style.setProperty("--gh-bg-dim", "${bgDim}"); try { localStorage.setItem("__gh_bg_dim__", "${bgDim}"); } catch {}`
  );
}

async function pushBgBlurToAntigravity(bgBlur) {
  const blurNum = Number(bgBlur) || 0;
  const scale = bgScaleForBlur(blurNum);
  await evalInAllAppTargets(
    `document.documentElement.style.setProperty("--gh-bg-blur", "${blurNum}px"); document.documentElement.style.setProperty("--gh-bg-scale", "${scale}"); try { localStorage.setItem("__gh_bg_blur__", "${blurNum}"); } catch {}`
  );
}

async function pushThemeMaterialToAntigravity(prefs) {
  const preset = THEME_PRESETS.includes(prefs.themePreset) ? prefs.themePreset : "crystal";
  const tex = prefs.textureEnabled !== false ? "1" : "0";
  const spec = prefs.specularGlow !== false ? "1" : "0";
  await evalInAllAppTargets(
    `document.documentElement.dataset.ghPreset = "${preset}"; document.documentElement.dataset.ghTexture = "${tex}"; document.documentElement.dataset.ghSpecular = "${spec}";`
  );
}

function recordEasterEggUnlock(eggId) {
  let unlockedNow = false;
  if (VALID_EGG_IDS.has(eggId)) {
    const set = new Set(Array.isArray(currentPrefs.unlockedEggs) ? currentPrefs.unlockedEggs : []);
    if (!set.has(eggId)) {
      set.add(eggId);
      unlockedNow = true;
    }
    currentPrefs.unlockedEggs = [...set];
    currentPrefs.totalEggsTriggered = (currentPrefs.totalEggsTriggered || 0) + 1;
    savePrefs(currentPrefs);
  }
  return {
    unlockedNow,
    unlockedEggs: currentPrefs.unlockedEggs || [],
    totalEggsTriggered: currentPrefs.totalEggsTriggered || 0,
  };
}

function isTrustedLocalOrigin(originHeader) {
  if (!originHeader) return true;
  const raw = String(originHeader).trim();
  if (!raw || raw === "null") return true;
  if (/^(?:file|vscode-file|app|capacitor):/i.test(raw)) return true;
  try {
    const u = new URL(raw);
    return u.hostname === "127.0.0.1" || u.hostname === "localhost" || u.hostname === "[::1]" || u.hostname === "::1";
  } catch {
    return false;
  }
}

function createHttpServer() {
  const server = http.createServer(async (req, res) => {
    const reqOrigin = req.headers.origin;
    const originTrusted = isTrustedLocalOrigin(reqOrigin);
    res.setHeader("Access-Control-Allow-Origin", originTrusted && reqOrigin ? reqOrigin : `http://127.0.0.1:${PORT}`);
    res.setHeader("Vary", "Origin");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, HEAD, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
    res.setHeader("Cache-Control", "no-cache");

    if (!originTrusted) {
      res.writeHead(403, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: false, error: "Untrusted origin" }));
      return;
    }

    if (req.method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }

    const reqUrl = new URL(req.url || "/", `http://127.0.0.1:${PORT}`);
    if (reqUrl.pathname === "/health") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          ok: true,
          version: VERSION,
          platform: process.platform,
          petHostMode: USE_EMBEDDED_PET ? "embedded" : "native",
          bgDim: currentPrefs.bgDim,
          bgBlur: currentPrefs.bgBlur,
          themePreset: currentPrefs.themePreset,
          textureEnabled: currentPrefs.textureEnabled,
          specularGlow: currentPrefs.specularGlow,
          petVisible: currentPrefs.petVisible,
          language: currentPrefs.language || "zh-CN",
          workState: currentWorkState,
          unlockedEggsCount: (currentPrefs.unlockedEggs || []).length,
          update: publicUpdateStatus(),
          cdpConnected,
          sseClients: sseClients.size,
        })
      );
      return;
    }

    if (reqUrl.pathname === "/api/update/status") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(publicUpdateStatus()));
      return;
    }

    if (reqUrl.pathname === "/api/update/check") {
      if (req.method === "POST") {
        const st = await checkForUpdates({ manual: true });
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(st));
        return;
      }
      res.writeHead(405);
      res.end("Method not allowed");
      return;
    }

    if (reqUrl.pathname === "/api/update/apply") {
      if (req.method === "POST") {
        if (updateRuntime.installing) {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: true, alreadyInstalling: true, status: publicUpdateStatus() }));
          return;
        }
        applyGitHubUpdate().catch((err) => {
          console.error("[updater] apply failed:", err?.message || err);
        });
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true, started: true, status: publicUpdateStatus() }));
        return;
      }
      res.writeHead(405);
      res.end("Method not allowed");
      return;
    }

    if (reqUrl.pathname === "/api/relaunch-antigravity") {
      if (req.method === "POST") {
        try {
          const child = spawn(process.execPath, [RELAUNCH_SCRIPT_PATH], {
            detached: true,
            stdio: "ignore",
            windowsHide: true,
          });
          child.unref();
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: true, relaunching: true }));
        } catch (err) {
          res.writeHead(500, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: false, error: String(err?.message || err) }));
        }
        return;
      }
      res.writeHead(405);
      res.end("Method not allowed");
      return;
    }

    if (reqUrl.pathname === "/api/events") {
      res.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        Connection: "keep-alive",
      });
      res.write(
        `event: visibility\ndata: ${JSON.stringify({
          visible: currentPrefs.petVisible,
          orb: !cdpConnected && !currentPrefs.petVisible,
        })}\n\n`
      );
      res.write(`event: cdp-status\ndata: ${JSON.stringify({ connected: cdpConnected })}\n\n`);
      res.write(`event: panel-state\ndata: ${JSON.stringify({ open: panelIsOpen })}\n\n`);
      res.write(`event: prefs\ndata: ${JSON.stringify(publicPrefs(currentPrefs))}\n\n`);
      res.write(`event: work-state\ndata: ${JSON.stringify({ state: currentWorkState })}\n\n`);
      res.write(`event: quota\ndata: ${JSON.stringify(buildQuotaPayload())}\n\n`);
      res.write(`event: update-status\ndata: ${JSON.stringify(publicUpdateStatus())}\n\n`);
      sseClients.add(res);
      const ping = setInterval(() => {
        try {
          res.write(": ping\n\n");
        } catch {
          clearInterval(ping);
          sseClients.delete(res);
        }
      }, 20000);
      req.on("close", () => {
        clearInterval(ping);
        sseClients.delete(res);
      });
      return;
    }

    if (reqUrl.pathname === "/api/pet-state") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          visible: currentPrefs.petVisible,
          bgDim: currentPrefs.bgDim,
          workState: currentWorkState,
          cdpConnected,
        })
      );
      return;
    }

    if (reqUrl.pathname === "/api/pet-toggle") {
      if (req.method === "POST") {
        const body = await readJsonBody(req);
        const nextVisible =
          typeof body.visible === "boolean" ? body.visible : !currentPrefs.petVisible;
        currentPrefs.petVisible = nextVisible;
        savePrefs(currentPrefs);
        if (nextVisible) {
          const prevEmb = USE_EMBEDDED_PET;
          await ensureFloatingPetRunning();
          if (USE_EMBEDDED_PET !== prevEmb) {
            tick().catch(() => {});
          }
        }
        broadcastEvent("visibility", {
          visible: currentPrefs.petVisible,
          orb: !cdpConnected && !currentPrefs.petVisible,
        });
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ visible: currentPrefs.petVisible }));
      return;
    }

    if (reqUrl.pathname === "/api/pet-visibility") {
      if (req.method === "POST") {
        const body = await readJsonBody(req);
        if (typeof body.visible === "boolean") {
          currentPrefs.petVisible = body.visible;
          savePrefs(currentPrefs);
          broadcastEvent("visibility", {
            visible: currentPrefs.petVisible,
            orb: !cdpConnected && !currentPrefs.petVisible,
          });
        }
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ visible: currentPrefs.petVisible }));
      return;
    }

    if (reqUrl.pathname === "/api/work-state") {
      if (req.method === "POST") {
        const body = await readJsonBody(req);
        if (typeof body.state === "string") {
          setWorkState(
            body.state,
            typeof body.source === "string" ? body.source : "api",
            typeof body.windowId === "string" ? body.windowId : ""
          );
        }
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ state: currentWorkState }));
      return;
    }

    if (reqUrl.pathname === "/api/pet-entrance") {
      if (req.method === "POST") {
        const body = await readJsonBody(req);
        broadcastEvent("entrance", { reason: String(body?.reason || "launch"), ts: Date.now() });
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
      return;
    }

    if (reqUrl.pathname === "/api/panel-state") {
      if (req.method === "POST") {
        const body = await readJsonBody(req);
        if (typeof body.open === "boolean" && body.open !== panelIsOpen) {
          panelIsOpen = body.open;
          broadcastEvent("panel-state", { open: panelIsOpen, ts: Date.now() });
        }
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ open: panelIsOpen }));
      return;
    }

    if (reqUrl.pathname === "/api/panel-close") {
      if (req.method === "POST") {
        panelIsOpen = false;
        broadcastEvent("panel-close", { ts: Date.now() });
        broadcastEvent("panel-state", { open: false, ts: Date.now() });
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
      return;
    }

    if (reqUrl.pathname === "/api/pet-cmd") {
      if (req.method === "POST") {
        const body = await readJsonBody(req);
        broadcastEvent("pet-cmd", {
          cmd: String(body?.cmd || ""),
          arg: body?.arg ?? null,
          ts: Date.now(),
        });
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
      return;
    }

    if (reqUrl.pathname === "/api/pet-prefs") {
      if (req.method === "POST") {
        const body = await readJsonBody(req);
        let langChanged = false;
        if (typeof body.language === "string" && I18N.SUPPORTED_LANGS.includes(body.language) && body.language !== currentPrefs.language) {
          currentPrefs.language = body.language;
          langChanged = true;
        }
        if (typeof body.boundToAgy === "boolean") currentPrefs.boundToAgy = body.boundToAgy;
        if (typeof body.soundEnabled === "boolean") currentPrefs.soundEnabled = body.soundEnabled;
        if (typeof body.showBubbles === "boolean") currentPrefs.showBubbles = body.showBubbles;
        if (typeof body.autoStroll === "boolean") currentPrefs.autoStroll = body.autoStroll;
        if (Number.isFinite(Number(body.sizePx))) {
          currentPrefs.sizePx = Math.max(180, Math.min(340, Math.round(Number(body.sizePx))));
        }
        if (Number.isFinite(Number(body.affinity))) {
          currentPrefs.affinity = Math.max(0, Math.round(Number(body.affinity)));
        }
        if (Number.isFinite(Number(body.pats))) {
          currentPrefs.pats = Math.max(0, Math.round(Number(body.pats)));
        }
        if (Number.isFinite(Number(body.feeds))) {
          currentPrefs.feeds = Math.max(0, Math.round(Number(body.feeds)));
        }
        if (Array.isArray(body.unlockedEggs)) {
          const merged = new Set(currentPrefs.unlockedEggs || []);
          for (const id of body.unlockedEggs) {
            if (VALID_EGG_IDS.has(id)) merged.add(id);
          }
          currentPrefs.unlockedEggs = [...merged];
        }
        if (Number.isFinite(Number(body.totalEggsTriggered))) {
          currentPrefs.totalEggsTriggered = Math.max(
            currentPrefs.totalEggsTriggered || 0,
            Math.round(Number(body.totalEggsTriggered))
          );
        }
        if (typeof body.lastFortuneDate === "string") {
          currentPrefs.lastFortuneDate = body.lastFortuneDate.slice(0, 20);
        }
        if (typeof body.lastFortuneText === "string") {
          currentPrefs.lastFortuneText = body.lastFortuneText.slice(0, 120);
        }
        if (body.care && typeof body.care === "object") {
          currentPrefs.care = sanitizePetCare({ ...(currentPrefs.care || defaultPetCare()), ...body.care }, currentPrefs.affinity);
        }
        savePrefs(currentPrefs);
        broadcastEvent("prefs", publicPrefs(currentPrefs));
        if (langChanged) {
          broadcastEvent("quota", buildQuotaPayload());
          emitUpdateStatus();
        }
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(publicPrefs(currentPrefs)));
      return;
    }

    if (reqUrl.pathname === "/api/easter-egg") {
      if (req.method === "POST") {
        const body = await readJsonBody(req);
        const eggId = String(body?.eggId || "");
        const themeFx = typeof body?.themeFx === "string" ? body.themeFx : eggId;
        const source = typeof body?.source === "string" ? body.source : "pet";
        const kw = typeof body?.kw === "string" ? body.kw.slice(0, 32) : "";
        const result = recordEasterEggUnlock(eggId);
        broadcastEvent("prefs", publicPrefs(currentPrefs));
        broadcastEvent("easter-egg", {
          eggId,
          themeFx,
          source,
          kw,
          unlockedNow: result.unlockedNow,
          unlockedEggs: result.unlockedEggs,
          ts: Date.now(),
        });
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true, eggId, ...result }));
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          unlockedEggs: currentPrefs.unlockedEggs || [],
          totalEggsTriggered: currentPrefs.totalEggsTriggered || 0,
        })
      );
      return;
    }

    if (reqUrl.pathname === "/api/theme-preset") {
      if (req.method === "POST") {
        const body = await readJsonBody(req);
        if (THEME_PRESETS.includes(body?.themePreset)) {
          currentPrefs.themePreset = body.themePreset;
        } else {
          const idx = THEME_PRESETS.indexOf(currentPrefs.themePreset);
          currentPrefs.themePreset = THEME_PRESETS[(idx + 1) % THEME_PRESETS.length];
        }
        savePrefs(currentPrefs);
        broadcastEvent("prefs", publicPrefs(currentPrefs));
        await pushThemeMaterialToAntigravity(currentPrefs);
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ themePreset: currentPrefs.themePreset }));
      return;
    }

    if (reqUrl.pathname === "/api/quota") {
      const force = reqUrl.searchParams.get("refresh") === "1";
      await refreshCustomQuotaIfNeeded(force);
      const payload = buildQuotaPayload();
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(payload));
      return;
    }

    if (reqUrl.pathname === "/api/quota-snapshot") {
      if (req.method === "POST") {
        const body = await readJsonBody(req);
        const wid = typeof body?.windowId === "string" && body.windowId ? body.windowId.slice(0, 40) : "default";
        let changed = false;
        if (typeof body?.activeModel === "string" && body.activeModel.trim()) {
          const m = body.activeModel.trim().slice(0, 80);
          const nextFam = classifyModelFamily(m);
          const rawEffortHint = typeof body?.thinkingEffort === "string" ? body.thinkingEffort.slice(0, 24) : "";
          const parsedEffort = classifyThinkingEffort(m, rawEffortHint);
          const nextBase = stripThinkingEffortBase(m);
          const prevWindowFam = windowModelFamilies.get(wid) || "";
          const prevWinState = windowModelStates.get(wid) || null;
          if (nextFam) windowModelFamilies.set(wid, nextFam);
          if (m !== quotaRuntime.activeModel) {
            quotaRuntime.activeModel = m;
            if (nextFam) lastDetectedModelFamily = nextFam;
            changed = true;
          }

          // Detect (Thinking) -> non-thinking base toggle on the exact same model as downshifting to "low"
          let effectiveNextEffort = parsedEffort;
          if (
            prevWinState &&
            prevWinState.base &&
            prevWinState.base === nextBase &&
            prevWinState.effort === "high" &&
            !parsedEffort
          ) {
            effectiveNextEffort = "low";
          }
          windowModelStates.set(wid, {
            family: nextFam || prevWindowFam,
            effort: effectiveNextEffort,
            base: nextBase,
          });
          if (prevWinState?.effort) seenThinkingEfforts.add(prevWinState.effort);
          if (effectiveNextEffort) seenThinkingEfforts.add(effectiveNextEffort);

          const nowMs = Date.now();
          const famSwitched = Boolean(prevWindowFam && nextFam && prevWindowFam !== nextFam);
          if (famSwitched && nowMs - lastModelCameoAt > 2500) {
            lastModelCameoAt = nowMs;
            if (nextFam === "claude" && !(currentPrefs.unlockedEggs || []).includes("claude_ojou")) {
              const resEgg = recordEasterEggUnlock("claude_ojou");
              broadcastEvent("prefs", publicPrefs(currentPrefs));
              broadcastEvent("easter-egg", {
                eggId: "claude_ojou",
                themeFx: "ojou",
                source: "agy",
                unlockedNow: resEgg.unlockedNow,
                unlockedEggs: resEgg.unlockedEggs,
                ts: Date.now(),
              });
            } else if (nextFam === "gpt" && !(currentPrefs.unlockedEggs || []).includes("chatgpt_dragon")) {
              const resEgg = recordEasterEggUnlock("chatgpt_dragon");
              broadcastEvent("prefs", publicPrefs(currentPrefs));
              broadcastEvent("easter-egg", {
                eggId: "chatgpt_dragon",
                themeFx: "matrix",
                source: "agy",
                unlockedNow: resEgg.unlockedNow,
                unlockedEggs: resEgg.unlockedEggs,
                ts: Date.now(),
              });
            } else {
              broadcastEvent("pet-cmd", { cmd: "modelCameo", arg: nextFam, ts: Date.now() });
            }
          }

          const explicitEffortClick = Boolean(body?.explicitEffortClick);
          const effortChanged =
            prevWinState !== null &&
            Boolean(effectiveNextEffort) &&
            prevWinState.effort !== effectiveNextEffort &&
            ((Boolean(prevWinState.effort) && (!famSwitched || explicitEffortClick)) ||
              (!prevWinState.effort && explicitEffortClick));

          if (effortChanged && nowMs - lastEffortCameoAt > 850) {
            lastEffortCameoAt = nowMs;
            const prevEff = prevWinState?.effort || "";
            const dispatchEffortSwitch = () => {
              const fxMap = {
                low: "zerog",
                medium: "twinstar",
                high: "gold",
                xhigh: "ojou",
                max: "konami",
              };
              const fx = fxMap[effectiveNextEffort] || "twinstar";
              const unlocked = currentPrefs.unlockedEggs || [];
              if (effectiveNextEffort === "low" && !unlocked.includes("effort_flash")) {
                const resEgg = recordEasterEggUnlock("effort_flash");
                broadcastEvent("prefs", publicPrefs(currentPrefs));
                broadcastEvent("easter-egg", {
                  eggId: "effort_flash",
                  themeFx: "zerog",
                  kw: "low",
                  source: "agy",
                  unlockedNow: resEgg.unlockedNow,
                  unlockedEggs: resEgg.unlockedEggs,
                  ts: Date.now(),
                });
              } else if (
                (effectiveNextEffort === "high" || effectiveNextEffort === "xhigh" || effectiveNextEffort === "max") &&
                !unlocked.includes("effort_overclock")
              ) {
                const resEgg = recordEasterEggUnlock("effort_overclock");
                broadcastEvent("prefs", publicPrefs(currentPrefs));
                broadcastEvent("easter-egg", {
                  eggId: "effort_overclock",
                  themeFx: fx,
                  kw: effectiveNextEffort,
                  source: "agy",
                  unlockedNow: resEgg.unlockedNow,
                  unlockedEggs: resEgg.unlockedEggs,
                  ts: Date.now(),
                });
              } else {
                broadcastEvent("theme-fx", { themeFx: fx, ts: Date.now() });
                broadcastEvent("pet-cmd", {
                  cmd: "effortCameo",
                  arg: { effort: effectiveNextEffort, prevEffort: prevEff, model: m },
                  ts: Date.now(),
                });
              }

              if (seenThinkingEfforts.size >= 3 && !(currentPrefs.unlockedEggs || []).includes("effort_master")) {
                setTimeout(() => {
                  if ((currentPrefs.unlockedEggs || []).includes("effort_master")) return;
                  const resMaster = recordEasterEggUnlock("effort_master");
                  broadcastEvent("prefs", publicPrefs(currentPrefs));
                  broadcastEvent("easter-egg", {
                    eggId: "effort_master",
                    themeFx: "twinstar",
                    source: "agy",
                    unlockedNow: resMaster.unlockedNow,
                    unlockedEggs: resMaster.unlockedEggs,
                    ts: Date.now(),
                  });
                }, 3100);
              }
            };

            if (famSwitched) setTimeout(dispatchEffortSwitch, 2200);
            else dispatchEffortSwitch();
          }
        }
        if (typeof body?.planName === "string" && body.planName.trim()) {
          quotaRuntime.antigravity.planName = body.planName.trim().slice(0, 48);
          changed = true;
        }
        if (typeof body?.credits === "string" && body.credits.trim()) {
          quotaRuntime.antigravity.credits = body.credits.trim().slice(0, 48);
          quotaRuntime.antigravity.updatedAt = Date.now();
          changed = true;
        }
        if (Array.isArray(body?.models) && body.models.length > 0) {
          const clean = [];
          for (const item of body.models.slice(0, 8)) {
            if (!item || typeof item.name !== "string") continue;
            const pct = Number(item.pct);
            if (!Number.isFinite(pct)) continue;
            clean.push({
              name: item.name.trim().slice(0, 44),
              group: typeof item.group === "string" ? item.group.trim().slice(0, 24) : "",
              window: typeof item.window === "string" ? item.window.trim().slice(0, 16) : "",
              pct: Math.max(0, Math.min(100, Math.round(pct))),
              reset: typeof item.reset === "string" ? item.reset.trim().slice(0, 40) : "",
            });
          }
          if (clean.length > 0) {
            quotaRuntime.antigravity.models = clean;
            quotaRuntime.antigravity.updatedAt = Date.now();
            currentPrefs.savedQuota = {
              planName: quotaRuntime.antigravity.planName,
              credits: quotaRuntime.antigravity.credits,
              models: clean,
              updatedAt: quotaRuntime.antigravity.updatedAt,
            };
            savePrefs(currentPrefs);
            changed = true;
          }
        }
        const payload = buildQuotaPayload();
        if (changed) broadcastEvent("quota", payload);
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true, quota: payload }));
        return;
      }
      res.writeHead(405);
      res.end("Method not allowed");
      return;
    }

    if (reqUrl.pathname === "/api/quota-config") {
      if (req.method === "POST") {
        const body = await readJsonBody(req);
        const prevCfg = sanitizeQuotaConfig(currentPrefs.quotaConfig);
        const merged = { ...prevCfg };
        if (typeof body.planName === "string") merged.planName = body.planName;
        if (typeof body.apiUrl === "string") merged.apiUrl = body.apiUrl;
        if (typeof body.apiKey === "string" && body.apiKey !== "__KEEP__") merged.apiKey = body.apiKey;
        if (typeof body.unit === "string") merged.unit = body.unit;
        if (body.manualTotal !== undefined) merged.manualTotal = Number(body.manualTotal) || 0;
        if (body.manualRemain !== undefined) merged.manualRemain = Number(body.manualRemain) || 0;
        currentPrefs.quotaConfig = sanitizeQuotaConfig(merged);
        savePrefs(currentPrefs);
        if (!currentPrefs.quotaConfig.apiUrl) {
          quotaRuntime.customApi = {
            ok: false,
            remaining: null,
            total: null,
            used: null,
            percent: null,
            currency: "",
            resetText: "",
            planName: "",
            error: "",
            updatedAt: 0,
          };
        } else {
          await refreshCustomQuotaIfNeeded(true);
        }
        broadcastEvent("prefs", publicPrefs(currentPrefs));
        const payload = buildQuotaPayload();
        broadcastEvent("quota", payload);
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true, quotaConfig: publicQuotaConfig(currentPrefs.quotaConfig), quota: payload }));
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(publicQuotaConfig(currentPrefs.quotaConfig)));
      return;
    }

    if (reqUrl.pathname === "/api/agv-action") {
      if (req.method === "POST") {
        const body = await readJsonBody(req);
        const action = String(body?.action || "");
        const result = await runAntigravityShortcut(action);
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(result));
        return;
      }
      res.writeHead(405);
      res.end("Method not allowed");
      return;
    }

    if (reqUrl.pathname === "/api/wallpaper") {
      if (req.method === "POST") {
        const body = await readJsonBody(req);
        let needReinject = false;
        let needMaterialPush = false;
        if (typeof body.bgEnabled === "boolean" && body.bgEnabled !== currentPrefs.bgEnabled) {
          currentPrefs.bgEnabled = body.bgEnabled;
          needReinject = true;
        }
        if ((body.bgMode === "video" || body.bgMode === "image") && body.bgMode !== currentPrefs.bgMode) {
          currentPrefs.bgMode = body.bgMode;
          needReinject = true;
        }
        if (DIM_LEVELS.includes(Number(body.bgDim))) {
          currentPrefs.bgDim = Number(body.bgDim);
          await pushBgDimToAntigravity(currentPrefs.bgDim);
        }
        if (body.bgBlur !== undefined && BLUR_LEVELS.includes(Number(body.bgBlur))) {
          currentPrefs.bgBlur = Number(body.bgBlur);
          await pushBgBlurToAntigravity(currentPrefs.bgBlur);
        }
        if (THEME_PRESETS.includes(body.themePreset) && body.themePreset !== currentPrefs.themePreset) {
          currentPrefs.themePreset = body.themePreset;
          needMaterialPush = true;
        }
        if (typeof body.textureEnabled === "boolean" && body.textureEnabled !== currentPrefs.textureEnabled) {
          currentPrefs.textureEnabled = body.textureEnabled;
          needMaterialPush = true;
        }
        if (typeof body.specularGlow === "boolean" && body.specularGlow !== currentPrefs.specularGlow) {
          currentPrefs.specularGlow = body.specularGlow;
          needMaterialPush = true;
        }
        savePrefs(currentPrefs);
        broadcastEvent("prefs", publicPrefs(currentPrefs));
        if (needMaterialPush && !needReinject) {
          await pushThemeMaterialToAntigravity(currentPrefs);
        }
        if (needReinject) {
          registeredVersions.clear();
          tick().catch(() => {});
        }
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          ok: true,
          bgEnabled: currentPrefs.bgEnabled,
          bgMode: currentPrefs.bgMode,
          bgDim: currentPrefs.bgDim,
          bgBlur: currentPrefs.bgBlur,
          themePreset: currentPrefs.themePreset,
          textureEnabled: currentPrefs.textureEnabled,
          specularGlow: currentPrefs.specularGlow,
          hasVideo: fs.existsSync(BG_VIDEO_PATH),
          hasImage: fs.existsSync(BG_PATH),
        })
      );
      return;
    }

    if (reqUrl.pathname === "/api/pick-wallpaper") {
      if (req.method === "POST") {
        try {
          let picked = "";
          if (IS_MAC) {
            const { stdout } = await execFileAsync("/usr/bin/osascript", [
              "-e",
              'POSIX path of (choose file with prompt "选择 Antigravity 壁纸（MP4/MOV/WEBM 动态视频 或 JPG/PNG/WEBP 图片）" of type {"public.mpeg-4", "com.apple.quicktime-movie", "org.webmproject.webm", "public.jpeg", "public.png", "org.webmproject.webp"})',
            ]);
            picked = stdout.trim();
          } else if (IS_WIN) {
            const psScript = [
              "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8",
              "Add-Type -AssemblyName System.Windows.Forms",
              "$owner = New-Object System.Windows.Forms.Form",
              "$owner.TopMost = $true",
              "$owner.StartPosition = 'Manual'",
              "$owner.Location = New-Object System.Drawing.Point(-32000, -32000)",
              "$owner.Size = New-Object System.Drawing.Size(1, 1)",
              "$owner.ShowInTaskbar = $false",
              "$owner.Show()",
              "$dlg = New-Object System.Windows.Forms.OpenFileDialog",
              "$dlg.Title = '选择 Antigravity 壁纸（MP4/MOV/WEBM 动态视频 或 JPG/PNG/WEBP 图片）'",
              "$dlg.Filter = '壁纸文件 (*.mp4;*.mov;*.m4v;*.webm;*.jpg;*.jpeg;*.png;*.webp)|*.mp4;*.mov;*.m4v;*.webm;*.jpg;*.jpeg;*.png;*.webp|所有文件 (*.*)|*.*'",
              "if ($dlg.ShowDialog($owner) -eq [System.Windows.Forms.DialogResult]::OK) { Write-Output $dlg.FileName }",
              "$owner.Close()",
              "$owner.Dispose()",
            ].join("; ");
            const { stdout } = await execFileAsync(
              "powershell.exe",
              ["-NoProfile", "-NonInteractive", "-STA", "-Command", psScript],
              { windowsHide: true }
            );
            picked = stdout.trim();
          } else {
            const { stdout } = await execFileAsync("zenity", [
              "--file-selection",
              "--title=选择 Antigravity 壁纸",
              "--file-filter=Wallpaper | *.mp4 *.mov *.m4v *.webm *.jpg *.jpeg *.png *.webp",
            ]);
            picked = stdout.trim();
          }
          if (!picked || !fs.existsSync(picked)) {
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ ok: false, cancelled: true }));
            return;
          }
          const ext = path.extname(picked).toLowerCase();
          const isVideo = [".mp4", ".mov", ".m4v", ".webm"].includes(ext);
          fs.mkdirSync(path.dirname(BG_PATH), { recursive: true });
          const dest = isVideo ? BG_VIDEO_PATH : BG_PATH;
          fs.copyFileSync(picked, dest);
          currentPrefs.bgEnabled = true;
          currentPrefs.bgMode = isVideo ? "video" : "image";
          currentPrefs.customWallpaper = true;
          savePrefs(currentPrefs);
          broadcastEvent("prefs", publicPrefs(currentPrefs));
          registeredVersions.clear();
          tick().catch(() => {});
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              ok: true,
              mode: currentPrefs.bgMode,
              fileName: path.basename(picked),
            })
          );
        } catch (err) {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: false, cancelled: true, error: String(err?.message || err) }));
        }
        return;
      }
      res.writeHead(405);
      res.end("Method not allowed");
      return;
    }

    if (reqUrl.pathname === "/api/bg-dim") {
      if (req.method === "POST") {
        const idx = DIM_LEVELS.indexOf(currentPrefs.bgDim);
        currentPrefs.bgDim = DIM_LEVELS[(idx + 1) % DIM_LEVELS.length];
        savePrefs(currentPrefs);
        broadcastEvent("prefs", publicPrefs(currentPrefs));
        await pushBgDimToAntigravity(currentPrefs.bgDim);
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ bgDim: currentPrefs.bgDim }));
      return;
    }

    if (reqUrl.pathname === "/api/bg-blur") {
      if (req.method === "POST") {
        const idx = BLUR_LEVELS.indexOf(currentPrefs.bgBlur);
        currentPrefs.bgBlur = BLUR_LEVELS[(idx + 1) % BLUR_LEVELS.length];
        savePrefs(currentPrefs);
        broadcastEvent("prefs", publicPrefs(currentPrefs));
        await pushBgBlurToAntigravity(currentPrefs.bgBlur);
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ bgBlur: currentPrefs.bgBlur }));
      return;
    }

    if (reqUrl.pathname === "/pet-window.html") {
      serveFileWithRange(req, res, PET_HTML_PATH, "text/html; charset=utf-8");
      return;
    }

    if (reqUrl.pathname === "/dialogue-bank.js") {
      serveFileWithRange(req, res, DIALOGUE_BANK_PATH, "application/javascript; charset=utf-8");
      return;
    }

    if (reqUrl.pathname === "/i18n.js") {
      serveFileWithRange(req, res, I18N_PATH, "application/javascript; charset=utf-8");
      return;
    }

    if (reqUrl.pathname === "/version.json") {
      serveFileWithRange(req, res, VERSION_JSON_PATH, "application/json; charset=utf-8");
      return;
    }

    if (reqUrl.pathname === "/sheets/manifest.json") {
      serveFileWithRange(req, res, path.join(SHEETS_DIR, "manifest.json"), "application/json");
      return;
    }

    if (reqUrl.pathname === "/sheets/rest.png" || reqUrl.pathname === "/sheets/sleep.png" || reqUrl.pathname === "/sheets/drowsy.png") {
      serveFileWithRange(req, res, path.join(SHEETS_DIR, path.basename(reqUrl.pathname)), "image/png");
      return;
    }

    const sheetMatch = reqUrl.pathname.match(/^\/sheets\/([a-z0-9_]+\.webp)$/);
    if (sheetMatch && ALLOWED_WEBP_RE.test(sheetMatch[1])) {
      serveFileWithRange(req, res, path.join(SHEETS_DIR, sheetMatch[1]), "image/webp");
      return;
    }

    const plateMatch = reqUrl.pathname.match(/^\/theme\/plates\/([a-z0-9-]+\.png)$/);
    if (plateMatch && ALLOWED_PLATE_RE.test(plateMatch[1])) {
      serveFileWithRange(req, res, path.join(PLATES_DIR, plateMatch[1]), "image/png");
      return;
    }

    if (reqUrl.pathname === "/theme/panel-plate.svg") {
      res.writeHead(200, { "Content-Type": "image/svg+xml; charset=utf-8" });
      res.end(buildPanelPlateSvg());
      return;
    }

    if (reqUrl.pathname === "/theme/bg.jpg") {
      serveFileWithRange(req, res, BG_PATH, "image/jpeg");
      return;
    }

    if (reqUrl.pathname === "/theme/bg.mp4") {
      serveFileWithRange(req, res, BG_VIDEO_PATH, "video/mp4");
      return;
    }

    const webmMatch = reqUrl.pathname.match(/^\/webm\/([a-z0-9_]+\.webm)$/);
    if (webmMatch && ALLOWED_WEBM_RE.test(webmMatch[1])) {
      serveFileWithRange(req, res, path.join(WEBM_DIR, webmMatch[1]), "video/webm");
      return;
    }

    const wavMatch = reqUrl.pathname.match(/^\/sounds\/([a-z0-9_]+\.wav)$/);
    if (wavMatch && ALLOWED_WAV_RE.test(wavMatch[1])) {
      serveFileWithRange(req, res, path.join(SOUNDS_DIR, wavMatch[1]), "audio/wav");
      return;
    }

    res.writeHead(404);
    res.end("Not found");
  });

  activeServer = server;
  let bindRetries = 0;
  server.on("error", (err) => {
    if (err && err.code === "EADDRINUSE" && bindRetries < 8) {
      bindRetries += 1;
      setTimeout(() => {
        try {
          server.listen(PORT, "127.0.0.1");
        } catch {}
      }, 320);
      return;
    }
    console.error(`[loop-companion] HTTP server error (${err?.code || "ERR"}):`, err?.message || err);
  });
  server.listen(PORT, "127.0.0.1", () => {
    console.log(`[loop-companion] HTTP asset server v${VERSION} listening on http://127.0.0.1:${PORT}`);
  });
  return server;
}

async function runAntigravityShortcut(action) {
  const ports = await getCandidatePorts();
  for (const port of ports) {
    const targets = await listTargets(port);
    const appTargets = findAppTargets(targets).filter((t) => verifiedTargetMap.has(t.webSocketDebuggerUrl));
    const candidateTargets = appTargets.length > 0 ? appTargets : findAppTargets(targets);
    const main = candidateTargets[0] || null;
    if (!main?.webSocketDebuggerUrl) continue;

    if (action === "reload_theme") {
      try {
        for (const target of candidateTargets) {
          if (!verifiedTargetMap.has(target.webSocketDebuggerUrl)) continue;
          try {
            await cdpSend(target.webSocketDebuggerUrl, [
              {
                method: "Runtime.evaluate",
                params: {
                  expression: `if (typeof window.__geminiHakimiLoopCleanup === "function") window.__geminiHakimiLoopCleanup(); "cleaned";`,
                  returnByValue: true,
                },
              },
            ]);
          } catch {}
          registeredVersions.delete(target.webSocketDebuggerUrl);
          verifiedTargetMap.delete(target.webSocketDebuggerUrl);
        }
        await tick();
        return { ok: true, cdpConnected: true, action };
      } catch (e) {
        return { ok: false, cdpConnected: false, error: String(e?.message || e) };
      }
    }

    const exprMap = {
      new_chat: `(() => {
        const btn = Array.from(document.querySelectorAll("button, a")).find((el) => /New Conversation/i.test((el.innerText || "").trim()));
        if (btn) { btn.click(); return "clicked:new_chat"; }
        const isMacOs = /Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent || "");
        window.dispatchEvent(new KeyboardEvent("keydown", { key: "n", metaKey: isMacOs, ctrlKey: !isMacOs, bubbles: true }));
        return "key:new_chat";
      })()`,
      settings: `(() => {
        const sb = document.querySelector('[role="navigation"][aria-label="Sidebar"]') || document;
        const btn = Array.from(sb.querySelectorAll("button, a")).find((el) => (el.innerText || "").trim() === "Settings");
        if (btn) { btn.click(); return "clicked:settings"; }
        return "not-found";
      })()`,
      models_settings: `(async () => {
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        if (
          document.querySelector('[data-testid="input-cancel-button"], button.agy-stop-button') ||
          document.querySelector('[role="alertdialog"], [role="menu"], [role="listbox"]')
        ) {
          return "busy:harness-active";
        }
        const existingDlg = document.querySelector("[role=dialog]");
        if (existingDlg) {
          const hasModelsTab = Array.from(existingDlg.querySelectorAll("button, a, [role=tab]")).some((el) =>
            /^(Models|Model|模型)$/i.test((el.innerText || "").trim())
          );
          if (!hasModelsTab) return "busy:other-dialog";
        }
        const wasOpen = Boolean(existingDlg);
        const prevFocus = document.activeElement;
        let hideStyle = null;
        if (!wasOpen) {
          hideStyle = document.createElement("style");
          hideStyle.id = "gh-silent-quota-sync";
          hideStyle.textContent = '[role="dialog"], [data-base-ui-backdrop], [data-backdrop] { opacity: 0 !important; pointer-events: none !important; transition: none !important; animation: none !important; }';
          document.head.appendChild(hideStyle);
        }
        try {
          const clickModels = () => {
            const dlgScope = document.querySelector("[role=dialog]");
            if (!dlgScope) return false;
            const m = Array.from(dlgScope.querySelectorAll("button, a, [role=tab]")).find((el) => /^(Models|Model|Quota|Usage|Plan|Billing|模型|配额)$/i.test((el.innerText || "").trim()));
            if (m) { m.click(); return true; }
            return false;
          };
          if (!wasOpen) {
            const sb = document.querySelector('[role="navigation"][aria-label="Sidebar"]') || document;
            const btn = Array.from(sb.querySelectorAll("button, a")).find((el) => (el.innerText || "").trim() === "Settings");
            if (!btn) return "not-found";
            btn.click();
            for (let i = 0; i < 10; i++) {
              await wait(45);
              if (document.querySelector("[role=dialog]")) break;
            }
          }
          clickModels();
          for (let i = 0; i < 18; i++) {
            await wait(45);
            const dlg = document.querySelector("[role=dialog]");
            if (dlg && /(?:Limit\\s+Remaining|\\d{1,3}%)/i.test(dlg.innerText || "")) break;
          }
          let synced = false;
          if (typeof window.__ghScanQuotaNow === "function") {
            synced = Boolean(await window.__ghScanQuotaNow(true));
          }
          if (!wasOpen && document.querySelector("[role=dialog]")) {
            const closeBtn =
              document.querySelector("[role=dialog] button[aria-label*=Close], [role=dialog] button[aria-label*=close]") ||
              Array.from(document.querySelectorAll("[role=dialog] button")).find((b) => b.getAttribute("aria-label") === "Close");
            if (closeBtn) closeBtn.click();
            await wait(30);
            if (prevFocus && typeof prevFocus.focus === "function" && prevFocus !== document.body) {
              try { prevFocus.focus({ preventScroll: true }); } catch {}
            }
          }
          return synced ? "synced:models" : "opened:models";
        } finally {
          if (hideStyle) hideStyle.remove();
          document.getElementById("gh-silent-quota-sync")?.remove();
        }
      })()`,
      plugins: `(() => {
        const sb = document.querySelector('[role="navigation"][aria-label="Sidebar"]') || document;
        const btn = Array.from(sb.querySelectorAll("button, a")).find((el) => (el.innerText || "").trim() === "Plugins");
        if (btn) { btn.click(); return "clicked:plugins"; }
        return "not-found";
      })()`,
      automations: `(() => {
        const sb = document.querySelector('[role="navigation"][aria-label="Sidebar"]') || document;
        const btn = Array.from(sb.querySelectorAll("button, a")).find((el) => (el.innerText || "").trim() === "Automations");
        if (btn) { btn.click(); return "clicked:automations"; }
        return "not-found";
      })()`,
    };

    const expression = exprMap[action];
    if (!expression) return { ok: false, cdpConnected: true, error: "unknown_action" };
    try {
      const res = await cdpSend(main.webSocketDebuggerUrl, [
        { method: "Runtime.evaluate", params: { expression, awaitPromise: action === "models_settings", returnByValue: true } },
      ]);
      const val = res?.[0]?.result?.result?.value || "done";
      return { ok: true, cdpConnected: true, action, result: val, quota: action === "models_settings" ? buildQuotaPayload() : undefined };
    } catch (e) {
      return { ok: false, cdpConnected: false, error: String(e?.message || e) };
    }
  }
  return { ok: false, cdpConnected: false, needRelaunch: true };
}

let silentQuotaSyncInFlight = false;
let lastSilentQuotaSyncAt = 0;
async function silentSyncQuotaIfNeeded(force = false) {
  if (!force) return false;
  if (silentQuotaSyncInFlight) return false;
  if (currentWorkState !== "idle" && currentWorkState !== "success") return false;
  const now = Date.now();
  if (now - lastSilentQuotaSyncAt < 8000) return false;
  silentQuotaSyncInFlight = true;
  lastSilentQuotaSyncAt = now;
  try {
    const ports = await getCandidatePorts();
    for (const port of ports) {
      const targets = await listTargets(port);
      const appTargets = findAppTargets(targets).filter((t) => verifiedTargetMap.has(t.webSocketDebuggerUrl));
      const main = appTargets[0];
      if (!main) continue;
      const chk = await cdpSend(main.webSocketDebuggerUrl, [{
        method: "Runtime.evaluate",
        params: {
          expression: `Boolean(document.querySelector("[role=dialog], [role=alertdialog], [role=menu], [role=listbox]") || (window.__ghLastKeyAt && Date.now() - window.__ghLastKeyAt < 3000))`,
          returnByValue: true,
        },
      }]);
      if (chk?.[0]?.result?.result?.value === true) return false;
      break;
    }
    const r = await runAntigravityShortcut("models_settings");
    return Boolean(r?.ok);
  } catch {
    return false;
  } finally {
    silentQuotaSyncInFlight = false;
  }
}

function getAssetVersion() {
  const jpgMtime = fs.existsSync(BG_PATH) ? Math.floor(fs.statSync(BG_PATH).mtimeMs) : 0;
  const mp4Mtime = fs.existsSync(BG_VIDEO_PATH) ? Math.floor(fs.statSync(BG_VIDEO_PATH).mtimeMs) : 0;
  const sidebarPlatePath = path.join(PLATES_DIR, "sidebar-plate.png");
  const plateMtime = fs.existsSync(sidebarPlatePath) ? Math.floor(fs.statSync(sidebarPlatePath).mtimeMs) : 0;
  return `${jpgMtime}-${mp4Mtime}-${plateMtime}-${currentPrefs.bgEnabled ? 1 : 0}-${currentPrefs.bgMode}`;
}

// --- v6.0 Restrained Architectural & Mathematical Composition Engine ---
// Real 3D orthographic geodesic projection (front/back Z-depth split) + parametric moiré interference + Swiss caliper drafting.
// Zero clipart symbols, zero cartoon moons/stars, zero uniform '+' wallpaper.

function projectSphere3D(latDeg, lonDeg, cx, cy, R, rxDeg, ryDeg, rzDeg) {
  const lat = (latDeg * Math.PI) / 180;
  const lon = (lonDeg * Math.PI) / 180;
  let x = Math.cos(lat) * Math.cos(lon);
  let y = Math.sin(lat);
  let z = Math.cos(lat) * Math.sin(lon);

  const rx = (rxDeg * Math.PI) / 180;
  const ry = (ryDeg * Math.PI) / 180;
  const rz = (rzDeg * Math.PI) / 180;

  // Rotate X
  let y1 = y * Math.cos(rx) - z * Math.sin(rx);
  let z1 = y * Math.sin(rx) + z * Math.cos(rx);
  y = y1;
  z = z1;
  // Rotate Y
  let x1 = x * Math.cos(ry) + z * Math.sin(ry);
  z1 = -x * Math.sin(ry) + z * Math.cos(ry);
  x = x1;
  z = z1;
  // Rotate Z
  x1 = x * Math.cos(rz) - y * Math.sin(rz);
  y1 = x * Math.sin(rz) + y * Math.cos(rz);
  x = x1;
  y = y1;

  return { x: cx + x * R, y: cy - y * R, z };
}

function buildDepthSplitPath(pts, frontAttr, backAttr) {
  let frontD = "";
  let backD = "";
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    const prev = i > 0 ? pts[i - 1] : null;
    const isFront = p.z >= 0;
    const prevFront = prev ? prev.z >= 0 : !isFront;
    const cmd = !prev || isFront !== prevFront ? "M" : "L";
    const seg = `${cmd}${p.x.toFixed(1)} ${p.y.toFixed(1)} `;
    if (isFront) frontD += seg;
    else backD += seg;
  }
  let out = "";
  if (backD) out += `<path d="${backD.trim()}" ${backAttr}/>`;
  if (frontD) out += `<path d="${frontD.trim()}" ${frontAttr}/>`;
  return out;
}

function buildGeodesicSphereMarkup({
  cx,
  cy,
  R,
  rx = 24,
  ry = -30,
  rz = -17,
  meridians = 16,
  parallels = [-75, -60, -45, -30, -15, 0, 15, 30, 45, 60, 75],
  frontStroke = "rgba(208,220,255,0.125)",
  backStroke = "rgba(196,210,255,0.036)",
  equatorStroke = "url(#ghGradPrism)",
  inclinedStroke = "url(#ghGradCool)",
  inclined2Stroke = "url(#ghGradWarm)",
  includeReticles = true,
}) {
  let out = "";

  // Subtle horizon silhouette ring
  out += `<circle cx="${cx}" cy="${cy}" r="${R}" stroke="rgba(208,220,255,0.11)" stroke-width="0.55"/>`;
  out += `<circle cx="${cx}" cy="${cy}" r="${(R - 3.5).toFixed(1)}" stroke="rgba(208,220,255,0.045)" stroke-width="0.4" stroke-dasharray="1.5 4"/>`;

  // Meridians (great circles from pole to pole)
  for (let m = 0; m < meridians; m++) {
    const lon = (m * 360) / meridians;
    const isMajor = m % 4 === 0;
    const pts = [];
    for (let lat = -90; lat <= 90; lat += 6) {
      pts.push(projectSphere3D(lat, lon, cx, cy, R, rx, ry, rz));
    }
    out += buildDepthSplitPath(
      pts,
      `stroke="${isMajor ? "rgba(214,226,255,0.17)" : frontStroke}" stroke-width="${isMajor ? "0.55" : "0.42"}"`,
      `stroke="${backStroke}" stroke-width="0.35" stroke-dasharray="1.5 3.5"`
    );
  }

  // Parallels (latitude rings)
  for (const lat of parallels) {
    const isEq = lat === 0;
    const pts = [];
    for (let lon = 0; lon <= 360; lon += 6) {
      pts.push(projectSphere3D(lat, lon, cx, cy, R, rx, ry, rz));
    }
    out += buildDepthSplitPath(
      pts,
      `stroke="${isEq ? equatorStroke : frontStroke}" stroke-width="${isEq ? "0.75" : "0.4"}"`,
      `stroke="${isEq ? "rgba(200,214,255,0.06)" : backStroke}" stroke-width="0.35" stroke-dasharray="1.5 3.5"`
    );
    // Fine micro-graduations along front equator arc
    if (isEq) {
      for (let lon = 0; lon < 360; lon += 5) {
        const pOuter = projectSphere3D(0, lon, cx, cy, R, rx, ry, rz);
        if (pOuter.z < 0.08) continue;
        const tickLen = lon % 30 === 0 ? 4.8 : lon % 15 === 0 ? 3.2 : 1.9;
        const pInner = projectSphere3D(0, lon, cx, cy, R - tickLen, rx, ry, rz);
        out += `<line x1="${pInner.x.toFixed(1)}" y1="${pInner.y.toFixed(1)}" x2="${pOuter.x.toFixed(1)}" y2="${pOuter.y.toFixed(1)}" stroke="rgba(220,232,255,${lon % 30 === 0 ? "0.28" : "0.13"})" stroke-width="${lon % 30 === 0 ? "0.6" : "0.4"}"/>`;
      }
    }
  }

  // Two inclined orbital great-circle planes (authentic armillary intersections)
  const inclinations = [
    { inc: 31, stroke: inclinedStroke, sw: "0.65", rScale: 1.07 },
    { inc: -27, stroke: inclined2Stroke, sw: "0.52", rScale: 1.13 },
  ];
  for (const cfg of inclinations) {
    const incRad = (cfg.inc * Math.PI) / 180;
    const pts = [];
    for (let a = 0; a <= 360; a += 5) {
      const t = (a * Math.PI) / 180;
      const ux = Math.cos(t);
      const uy = Math.sin(t) * Math.sin(incRad);
      const uz = Math.sin(t) * Math.cos(incRad);
      const latDeg = (Math.asin(Math.max(-1, Math.min(1, uy))) * 180) / Math.PI;
      const lonDeg = (Math.atan2(uz, ux) * 180) / Math.PI;
      pts.push(projectSphere3D(latDeg, lonDeg, cx, cy, R * cfg.rScale, rx, ry, rz));
    }
    out += buildDepthSplitPath(
      pts,
      `stroke="${cfg.stroke}" stroke-width="${cfg.sw}"`,
      `stroke="rgba(196,210,255,0.045)" stroke-width="0.35" stroke-dasharray="2 4"`
    );
  }

  // Subtle architectural precision reticles at ascending node & north pole
  if (includeReticles) {
    const pole = projectSphere3D(90, 0, cx, cy, R, rx, ry, rz);
    const nodeA = projectSphere3D(0, 180, cx, cy, R * 1.07, rx, ry, rz);
    const nodeB = projectSphere3D(24, 138, cx, cy, R, rx, ry, rz);
    const reticles = [
      { p: pole, r: 3.4, dot: "rgba(148,194,255,0.44)" },
      { p: nodeA, r: 2.8, dot: "rgba(232,212,168,0.46)" },
      { p: nodeB, r: 2.4, dot: "rgba(242,164,214,0.42)" },
    ];
    for (const rt of reticles) {
      const x = rt.p.x.toFixed(1);
      const y = rt.p.y.toFixed(1);
      const ext = rt.r + 3.5;
      out += `<circle cx="${x}" cy="${y}" r="${rt.r}" stroke="rgba(218,228,255,0.22)" stroke-width="0.5"/>`;
      out += `<circle cx="${x}" cy="${y}" r="1.0" fill="${rt.dot}"/>`;
      out += `<path d="M${(rt.p.x - ext).toFixed(1)} ${y}H${(rt.p.x - rt.r - 1).toFixed(1)}M${(rt.p.x + rt.r + 1).toFixed(1)} ${y}H${(rt.p.x + ext).toFixed(1)}M${x} ${(rt.p.y - ext).toFixed(1)}V${(rt.p.y - rt.r - 1).toFixed(1)}M${x} ${(rt.p.y + rt.r + 1).toFixed(1)}V${(rt.p.y + ext).toFixed(1)}" stroke="rgba(218,228,255,0.18)" stroke-width="0.45"/>`;
    }
  }
  return out;
}

function buildSidebarPlateSvg() {
  // Full-height restrained asymmetric architectural observatory plate (256x640, anchored bottom-right)
  const W = 256;
  const H = 640;
  const cx = 166;
  const cy = 408;
  const R = 122;

  let parts = "";

  // 1. Subtle architectural golden-ratio datum rails (left margin x=14, right vernier rail x=242)
  parts +=
    '<line x1="14" y1="96" x2="14" y2="386" stroke="rgba(204,218,255,0.065)" stroke-width="0.5"/>' +
    '<line x1="14" y1="430" x2="14" y2="554" stroke="rgba(204,218,255,0.065)" stroke-width="0.5"/>' +
    '<line x1="242" y1="54" x2="242" y2="554" stroke="rgba(204,218,255,0.075)" stroke-width="0.5"/>' +
    // Horizontal golden-section datum broken cleanly across focal sphere
    '<line x1="14" y1="408" x2="36" y2="408" stroke="rgba(204,218,255,0.12)" stroke-width="0.5"/>' +
    '<line x1="14" y1="554" x2="112" y2="554" stroke="rgba(204,218,255,0.08)" stroke-width="0.5"/>' +
    '<line x1="14" y1="224" x2="64" y2="224" stroke="rgba(204,218,255,0.06)" stroke-width="0.5"/>';

  // Chamfered corner joints at datum terminations (ending cleanly above the Hakimi footer divider)
  parts +=
    '<path d="M14 102V96H20" stroke="rgba(164,202,255,0.22)" stroke-width="0.6"/>' +
    '<path d="M14 548V554H20" stroke="rgba(242,164,214,0.20)" stroke-width="0.6"/>' +
    '<path d="M236 554H242V548" stroke="rgba(242,164,214,0.22)" stroke-width="0.6"/>';

  // 2. Right-rail precision vernier caliper ruler (y: 120..520)
  for (let y = 120; y <= 520; y += 5) {
    const isMajor = (y - 120) % 100 === 0;
    const isMid = (y - 120) % 25 === 0;
    const len = isMajor ? 9 : isMid ? 5.5 : 2.6;
    const op = isMajor ? 0.22 : isMid ? 0.12 : 0.055;
    parts += `<line x1="${(242 - len).toFixed(1)}" y1="${y}" x2="242" y2="${y}" stroke="rgba(208,220,255,${op})" stroke-width="${isMajor ? "0.55" : "0.4"}"/>`;
  }

  // 3. Parametric moiré / silk optical caustic interference veil (20 delicate converging curves)
  for (let i = 0; i < 20; i++) {
    const t = i / 19;
    const bell = Math.sin(t * Math.PI);
    const op = (0.014 + bell * 0.058).toFixed(3);
    const y0 = 112 + i * 7.2;
    const y3 = 468 + i * 4.8;
    const c1x = 188 - i * 4.8;
    const c1y = 228 + i * 9.5;
    const c2x = 64 + i * 5.2;
    const c2y = 368 + i * 4.2;
    parts += `<path d="M256 ${y0.toFixed(1)} C${c1x.toFixed(1)} ${c1y.toFixed(1)} ${c2x.toFixed(1)} ${c2y.toFixed(1)} 14 ${y3.toFixed(1)}" stroke="url(#ghGradWave)" stroke-opacity="${op}" stroke-width="0.4"/>`;
  }

  // 4. Open partial azimuth vernier arc on the visible left flank (R=142, 132°..244°)
  const rArc = 142;
  const aStart = (132 * Math.PI) / 180;
  const aEnd = (244 * Math.PI) / 180;
  const ax1 = (cx + Math.cos(aStart) * rArc).toFixed(1);
  const ay1 = (cy + Math.sin(aStart) * rArc).toFixed(1);
  const ax2 = (cx + Math.cos(aEnd) * rArc).toFixed(1);
  const ay2 = (cy + Math.sin(aEnd) * rArc).toFixed(1);
  parts += `<path d="M${ax1} ${ay1} A${rArc} ${rArc} 0 0 1 ${ax2} ${ay2}" stroke="url(#ghGradPrism)" stroke-opacity="0.22" stroke-width="0.55"/>`;
  for (let deg = 134; deg <= 242; deg += 2.5) {
    const rad = (deg * Math.PI) / 180;
    const isMaj = Math.abs((deg - 134) % 20) < 0.01;
    const isMed = Math.abs((deg - 134) % 10) < 0.01;
    const r0 = rArc - (isMaj ? 6.5 : isMed ? 4 : 2);
    const x1 = (cx + Math.cos(rad) * r0).toFixed(1);
    const y1 = (cy + Math.sin(rad) * r0).toFixed(1);
    const x2 = (cx + Math.cos(rad) * rArc).toFixed(1);
    const y2 = (cy + Math.sin(rad) * rArc).toFixed(1);
    parts += `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="rgba(212,224,255,${isMaj ? "0.24" : isMed ? "0.14" : "0.065"})" stroke-width="${isMaj ? "0.55" : "0.4"}"/>`;
  }

  // Tangential construction hairlines linking outer azimuth arc to left datum rail
  parts +=
    `<line x1="14" y1="224" x2="${ax2}" y2="${ay2}" stroke="rgba(180,206,255,0.08)" stroke-width="0.4" stroke-dasharray="2 4"/>` +
    `<line x1="14" y1="554" x2="${ax1}" y2="${ay1}" stroke="rgba(242,168,216,0.08)" stroke-width="0.4" stroke-dasharray="2 4"/>`;

  // 5. True 3D-projected oblique geodesic armillary sphere
  parts += buildGeodesicSphereMarkup({ cx, cy, R, rx: 24, ry: -31, rz: -17, includeReticles: true });

  // 6. Whisper-quiet architectural coordinate indices (no branding logo!)
  parts +=
    '<text x="17" y="219" font-family="ui-monospace,SFMono-Regular,Menlo,monospace" font-size="5.2" letter-spacing="1.4" fill="rgba(212,224,255,0.18)">23.44°</text>' +
    '<text x="17" y="549" font-family="ui-monospace,SFMono-Regular,Menlo,monospace" font-size="5.2" letter-spacing="1.5" fill="rgba(212,224,255,0.16)">01 / 16</text>';

  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" fill="none">` +
    '<defs>' +
    '<linearGradient id="ghGradPrism" x1="20" y1="260" x2="250" y2="540" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#84b8ff" stop-opacity="0.30"/><stop offset="50%" stop-color="#d4ccff" stop-opacity="0.18"/><stop offset="100%" stop-color="#f2a4d6" stop-opacity="0.28"/></linearGradient>' +
    '<linearGradient id="ghGradCool" x1="30" y1="280" x2="250" y2="480" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#88bcff" stop-opacity="0.26"/><stop offset="55%" stop-color="#c2b8ff" stop-opacity="0.14"/><stop offset="100%" stop-color="#e8d6a8" stop-opacity="0.22"/></linearGradient>' +
    '<linearGradient id="ghGradWarm" x1="250" y1="300" x2="40" y2="520" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#f2a4d6" stop-opacity="0.24"/><stop offset="50%" stop-color="#c8beff" stop-opacity="0.12"/><stop offset="100%" stop-color="#8cbaff" stop-opacity="0.20"/></linearGradient>' +
    '<linearGradient id="ghGradWave" x1="256" y1="140" x2="14" y2="540" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#88bcff"/><stop offset="52%" stop-color="#cec4ff"/><stop offset="100%" stop-color="#f2a6d8"/></linearGradient>' +
    '<radialGradient id="ghDepthWell" cx="65%" cy="64%" r="48%"><stop offset="0%" stop-color="#8eb8ff" stop-opacity="0.06"/><stop offset="55%" stop-color="#c89eff" stop-opacity="0.025"/><stop offset="100%" stop-color="#000000" stop-opacity="0"/></radialGradient>' +
    '</defs>' +
    `<rect width="${W}" height="${H}" fill="url(#ghDepthWell)"/>` +
    parts +
    '</svg>';
  return encodeURIComponent(svg);
}

function buildComposerPlateSvg() {
  // Right-flank restrained optical interference + cropped geodesic sweep (280x84)
  let parts = "";
  for (let i = 0; i < 14; i++) {
    const t = i / 13;
    const bell = Math.sin(t * Math.PI);
    const op = (0.015 + bell * 0.065).toFixed(3);
    const x0 = 54 + i * 11;
    const y0 = 84;
    const c1x = 148 + i * 5.2;
    const c1y = 66 - i * 4.4;
    const c2x = 206 + i * 4.4;
    const c2y = 26 - i * 1.4;
    parts += `<path d="M${x0.toFixed(1)} ${y0} C${c1x.toFixed(1)} ${c1y.toFixed(1)} ${c2x.toFixed(1)} ${c2y.toFixed(1)} 280 ${(4 + i * 5.2).toFixed(1)}" stroke="url(#cpWave)" stroke-opacity="${op}" stroke-width="0.42"/>`;
  }
  // Cropped eccentric concentric hairlines + micro-ticks at right edge
  parts +=
    '<circle cx="292" cy="92" r="88" stroke="rgba(208,220,255,0.09)" stroke-width="0.5"/>' +
    '<circle cx="292" cy="92" r="74" stroke="rgba(208,220,255,0.055)" stroke-width="0.4" stroke-dasharray="1.5 4"/>' +
    '<circle cx="292" cy="92" r="58" stroke="url(#cpWave)" stroke-opacity="0.14" stroke-width="0.55"/>';
  for (let deg = 185; deg <= 258; deg += 4) {
    const rad = (deg * Math.PI) / 180;
    const isMaj = (deg - 185) % 20 === 0;
    const r0 = 88 - (isMaj ? 5 : 2.2);
    const x1 = (292 + Math.cos(rad) * r0).toFixed(1);
    const y1 = (92 + Math.sin(rad) * r0).toFixed(1);
    const x2 = (292 + Math.cos(rad) * 88).toFixed(1);
    const y2 = (92 + Math.sin(rad) * 88).toFixed(1);
    parts += `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="rgba(216,228,255,${isMaj ? "0.22" : "0.09"})" stroke-width="0.42"/>`;
  }
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" width="280" height="84" viewBox="0 0 280 84" fill="none">' +
    '<defs><linearGradient id="cpWave" x1="40" y1="84" x2="280" y2="0" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#88bcff" stop-opacity="0"/><stop offset="45%" stop-color="#b8c4ff" stop-opacity="1"/><stop offset="100%" stop-color="#f2a4d6" stop-opacity="0.9"/></linearGradient></defs>' +
    parts +
    '</svg>';
  return encodeURIComponent(svg);
}

function buildBubblePlateSvg() {
  // Whisper-quiet curved silk contour veil tucked into lower-right negative space (180x76)
  let parts = "";
  for (let i = 0; i < 11; i++) {
    const t = i / 10;
    const op = (0.014 + Math.sin(t * Math.PI) * 0.055).toFixed(3);
    parts += `<path d="M${(32 + i * 10).toFixed(1)} 76 Q${(118 + i * 3.5).toFixed(1)} ${(54 - i * 3.6).toFixed(1)} 180 ${(8 + i * 5.8).toFixed(1)}" stroke="url(#bbWave)" stroke-opacity="${op}" stroke-width="0.4"/>`;
  }
  parts +=
    '<circle cx="188" cy="84" r="64" stroke="rgba(208,220,255,0.08)" stroke-width="0.45"/>' +
    '<circle cx="188" cy="84" r="46" stroke="rgba(242,166,216,0.08)" stroke-width="0.4" stroke-dasharray="1.5 3.5"/>';
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" width="180" height="76" viewBox="0 0 180 76" fill="none">' +
    '<defs><linearGradient id="bbWave" x1="20" y1="76" x2="180" y2="0" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#88bcff" stop-opacity="0"/><stop offset="55%" stop-color="#c4beff" stop-opacity="1"/><stop offset="100%" stop-color="#f2a4d6" stop-opacity="0.9"/></linearGradient></defs>' +
    parts +
    '</svg>';
  return encodeURIComponent(svg);
}

function buildOverviewPlateSvg() {
  // Bottom-right cropped 3D geodesic quarter-plate for Overview card & modals (260x260)
  let parts = "";
  for (let i = 0; i < 16; i++) {
    const t = i / 15;
    const op = (0.012 + Math.sin(t * Math.PI) * 0.052).toFixed(3);
    parts += `<path d="M${(20 + i * 10).toFixed(1)} 260 C${(110 + i * 6).toFixed(1)} ${(210 - i * 8).toFixed(1)} ${(180 + i * 4).toFixed(1)} ${(130 - i * 4).toFixed(1)} 260 ${(36 + i * 11).toFixed(1)}" stroke="url(#ghGradWave)" stroke-opacity="${op}" stroke-width="0.4"/>`;
  }
  parts += buildGeodesicSphereMarkup({
    cx: 218,
    cy: 218,
    R: 136,
    rx: 22,
    ry: -28,
    rz: -14,
    meridians: 14,
    includeReticles: true,
  });
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" width="260" height="260" viewBox="0 0 260 260" fill="none">' +
    '<defs>' +
    '<linearGradient id="ghGradPrism" x1="60" y1="80" x2="255" y2="255" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#84b8ff" stop-opacity="0.26"/><stop offset="55%" stop-color="#cfc6ff" stop-opacity="0.16"/><stop offset="100%" stop-color="#f2a4d6" stop-opacity="0.24"/></linearGradient>' +
    '<linearGradient id="ghGradCool" x1="60" y1="100" x2="255" y2="230" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#88bcff" stop-opacity="0.22"/><stop offset="100%" stop-color="#e8d6a8" stop-opacity="0.18"/></linearGradient>' +
    '<linearGradient id="ghGradWarm" x1="255" y1="90" x2="70" y2="255" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#f2a4d6" stop-opacity="0.20"/><stop offset="100%" stop-color="#8cbaff" stop-opacity="0.18"/></linearGradient>' +
    '<linearGradient id="ghGradWave" x1="20" y1="260" x2="260" y2="40" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#88bcff" stop-opacity="0"/><stop offset="50%" stop-color="#cec4ff" stop-opacity="1"/><stop offset="100%" stop-color="#f2a6d8" stop-opacity="0.9"/></linearGradient>' +
    '</defs>' +
    parts +
    '</svg>';
  return encodeURIComponent(svg);
}

function buildPanelPlateSvg() {
  // Exact-fit 356x274 architectural obsidian instrument chassis plate for Quick Panel
  // Zero top-right collision behind tabs; complex cropped 3D geodesic horizon + silk caustics live strictly in lower negative space!
  const W = 356;
  const H = 274;
  let parts = "";

  // 1. Recessed architectural chamfered inner hairline frame (inset 5px)
  parts +=
    '<path d="M13 5.5 H343 L350.5 13 V261 L343 268.5 H13 L5.5 261 V13 Z" stroke="rgba(206,218,255,0.075)" stroke-width="0.6"/>' +
    // Precision double-stepped architectural corner inlays (TL sapphire, BR sakura)
    '<path d="M5.5 22 V13 L13 5.5 H24" stroke="rgba(148,192,255,0.42)" stroke-width="0.8"/>' +
    '<path d="M9.5 19 V14.5 L14.5 9.5 H20" stroke="rgba(232,212,164,0.24)" stroke-width="0.55"/>' +
    '<path d="M350.5 252 V261 L343 268.5 H332" stroke="rgba(242,164,214,0.40)" stroke-width="0.8"/>' +
    '<path d="M346.5 255 V259.5 L341.5 264.5 H336" stroke="rgba(148,192,255,0.22)" stroke-width="0.55"/>' +
    // Subtle corner chamfer ticks on TR and BL
    '<path d="M336 5.5 H343 L350.5 13 V20" stroke="rgba(206,218,255,0.16)" stroke-width="0.6"/>' +
    '<path d="M20 268.5 H13 L5.5 261 V254" stroke="rgba(206,218,255,0.16)" stroke-width="0.6"/>';

  // 2. Left & right mid-margin micro-caliper ticks
  for (let i = -4; i <= 4; i++) {
    const y = 142 + i * 8;
    const len = i === 0 ? 5.5 : Math.abs(i) % 2 === 0 ? 3.5 : 2;
    const op = i === 0 ? 0.22 : 0.10;
    parts += `<line x1="5.5" y1="${y}" x2="${(5.5 + len).toFixed(1)}" y2="${y}" stroke="rgba(208,220,255,${op})" stroke-width="0.45"/>`;
    parts += `<line x1="${(350.5 - len).toFixed(1)}" y1="${y}" x2="350.5" y2="${y}" stroke="rgba(208,220,255,${op})" stroke-width="0.45"/>`;
  }

  // 3. Lower-half restrained 3D geodesic horizon + 14-strand parametric interference veil (strictly masked below header/tabs!)
  let lowerGeo = "";
  for (let i = 0; i < 14; i++) {
    const t = i / 13;
    const op = (0.015 + Math.sin(t * Math.PI) * 0.052).toFixed(3);
    lowerGeo += `<path d="M${(40 + i * 16).toFixed(1)} 274 C${(148 + i * 8).toFixed(1)} ${(242 - i * 6.5).toFixed(1)} ${(244 + i * 5.2).toFixed(1)} ${(196 - i * 4.2).toFixed(1)} 356 ${(128 + i * 9.5).toFixed(1)}" stroke="url(#ppWave)" stroke-opacity="${op}" stroke-width="0.42"/>`;
  }
  lowerGeo += buildGeodesicSphereMarkup({
    cx: 294,
    cy: 256,
    R: 132,
    rx: 20,
    ry: -28,
    rz: -12,
    meridians: 14,
    parallels: [-60, -40, -20, 0, 20, 40, 60],
    frontStroke: "rgba(208,220,255,0.095)",
    backStroke: "rgba(196,210,255,0.028)",
    includeReticles: false,
  });

  parts += `<g mask="url(#ppLowerMask)">${lowerGeo}</g>`;

  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" fill="none">` +
    '<defs>' +
    '<linearGradient id="ghGradPrism" x1="120" y1="140" x2="356" y2="274" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#84b8ff" stop-opacity="0.22"/><stop offset="50%" stop-color="#cfc6ff" stop-opacity="0.14"/><stop offset="100%" stop-color="#f2a4d6" stop-opacity="0.22"/></linearGradient>' +
    '<linearGradient id="ghGradCool" x1="140" y1="150" x2="356" y2="250" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#88bcff" stop-opacity="0.18"/><stop offset="100%" stop-color="#e8d6a8" stop-opacity="0.15"/></linearGradient>' +
    '<linearGradient id="ghGradWarm" x1="356" y1="150" x2="140" y2="274" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#f2a4d6" stop-opacity="0.18"/><stop offset="100%" stop-color="#8cbaff" stop-opacity="0.14"/></linearGradient>' +
    '<linearGradient id="ppWave" x1="40" y1="274" x2="356" y2="120" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#88bcff" stop-opacity="0"/><stop offset="48%" stop-color="#cec4ff" stop-opacity="1"/><stop offset="100%" stop-color="#f2a6d8" stop-opacity="0.9"/></linearGradient>' +
    '<linearGradient id="ppMaskGrad" x1="0" y1="96" x2="0" y2="268" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#000000"/><stop offset="32%" stop-color="#555555"/><stop offset="100%" stop-color="#ffffff"/></linearGradient>' +
    '<mask id="ppLowerMask"><rect x="6" y="96" width="344" height="172" fill="url(#ppMaskGrad)"/></mask>' +
    '</defs>' +
    parts +
    '</svg>'
  );
}

function buildInjectionScript(
  assetVersion,
  hasBgVideo,
  initialDim,
  bgEnabled = true,
  initialBlur = 0,
  themePreset = "crystal",
  textureEnabled = true,
  specularGlow = true,
  useEmbeddedPet = USE_EMBEDDED_PET
) {
  const initialScale = bgScaleForBlur(initialBlur);
  const safePreset = THEME_PRESETS.includes(themePreset) ? themePreset : "crystal";
  const PLATE_VER = VERSION;
  const COMPOSER_PLATE_URL = `http://127.0.0.1:${PORT}/theme/plates/composer-plate.png?v=${PLATE_VER}`;
  const BUBBLE_PLATE_URL = `http://127.0.0.1:${PORT}/theme/plates/bubble-plate.png?v=${PLATE_VER}`;
  const CARD_PLATE_URL = `http://127.0.0.1:${PORT}/theme/plates/card-plate.png?v=${PLATE_VER}`;
  const GRAIN_TILE_URL = `http://127.0.0.1:${PORT}/theme/plates/grain-tile.png?v=${PLATE_VER}`;
  const SILK_TILE_URL = `http://127.0.0.1:${PORT}/theme/plates/silk-weave-tile.png?v=${PLATE_VER}`;

  return `(() => {
  const TARGET_VERSION = "${VERSION}:${assetVersion}:${useEmbeddedPet ? "emb" : "nat"}";
  const WINDOW_ID =
    window.__ghWindowId || (window.__ghWindowId = "w_" + Math.random().toString(36).slice(2, 10));
  const BG_LAYER_ID = "gemini-hakimi-bg-layer";
  const BG_VIDEO_ID = "gemini-hakimi-bg-video";
  const SPARKLES_ID = "gemini-hakimi-sparkles-layer";
  const FX_VEIL_ID = "gemini-hakimi-fx-veil";
  const THEME_STYLE_ID = "gemini-hakimi-theme-style";
  const PET_HOST_ID = "gemini-hakimi-pet-host";
  const PANEL_HOST_ID = "gemini-hakimi-panel-host";
  const DRAG_SHIELD_ID = "gemini-hakimi-drag-shield";
  const USE_EMBEDDED_PET = ${useEmbeddedPet ? "true" : "false"};
  const INIT_PET_SIZE = ${Math.max(180, Math.min(340, Math.round(Number(currentPrefs.sizePx) || 240)))};
  const INIT_PET_VISIBLE = ${currentPrefs.petVisible !== false ? "true" : "false"};
  const SIDEBAR_I18N = ${JSON.stringify(Object.fromEntries(I18N.SUPPORTED_LANGS.map((l) => [l, I18N.UI[l].sidebar])))};
  let sidebarLang = ${JSON.stringify(currentPrefs.language || "zh-CN")};
  let sidebarUpdateState = ${JSON.stringify(publicUpdateStatus())};
  const BG_URL = "http://127.0.0.1:${PORT}/theme/bg.jpg?v=${assetVersion}";
  const BG_VIDEO_URL = "http://127.0.0.1:${PORT}/theme/bg.mp4?v=${assetVersion}";
  const BG_ENABLED = ${bgEnabled ? "true" : "false"};
  const HAS_BG_VIDEO = ${bgEnabled && hasBgVideo ? "true" : "false"};

  if (
    window.__geminiHakimiLoopVersion === TARGET_VERSION &&
    (!BG_ENABLED || document.getElementById(THEME_STYLE_ID)) &&
    (!HAS_BG_VIDEO || document.getElementById(BG_VIDEO_ID))
  ) {
    return "already-mounted";
  }
  if (!document.body || !document.head) return "not-ready";

  if (typeof window.__geminiHakimiLoopCleanup === "function") {
    try { window.__geminiHakimiLoopCleanup(); } catch {}
  }
  document.getElementById("gemini-hakimi-loop-root")?.remove();
  document.getElementById("gemini-hakimi-loop-style")?.remove();

  document.documentElement.style.setProperty("--gh-bg-dim", "${initialDim}");
  document.documentElement.style.setProperty("--gh-bg-blur", "${initialBlur}px");
  document.documentElement.style.setProperty("--gh-bg-scale", "${initialScale}");
  document.documentElement.style.setProperty("--gh-bg-w", "100vw");
  document.documentElement.style.setProperty("--gh-bg-pos", "right center");
  document.documentElement.style.setProperty("--gh-hole-clip", "none");
  delete document.documentElement.dataset.ghBrowserHole;
  document.documentElement.dataset.ghPreset = "${safePreset}";
  document.documentElement.dataset.ghTexture = "${textureEnabled ? "1" : "0"}";
  document.documentElement.dataset.ghSpecular = "${specularGlow ? "1" : "0"}";

  const themeStyle = document.createElement("style");
  themeStyle.id = THEME_STYLE_ID;
  themeStyle.textContent = \`
    /* --- v9.0 Tactile Material Presets (Crystal / Velvet / Aurora) --- */
    :root, html[data-gh-preset="crystal"] {
      --gh-grain-img: url("${GRAIN_TILE_URL}");
      --gh-grain-size: 128px 128px;
      --gh-spec-core: rgba(220, 234, 255, 0.13);
      --gh-spec-mid: rgba(246, 182, 228, 0.055);
      --gh-blur-panel: 30px;
      --gh-sat-panel: 185%;
      --gh-blur-card: 22px;
      --gh-sat-card: 165%;
      --gh-top-sheen: rgba(226, 238, 255, 0.095);
      --gh-rim-cool: rgba(154, 198, 255, 0.62);
      --gh-rim-gold: rgba(244, 222, 174, 0.42);
      --gh-rim-warm: rgba(248, 170, 222, 0.58);
      --gh-bevel-border: rgba(212, 222, 255, 0.25);
      --gh-bevel-inner-dark: rgba(10, 14, 34, 0.26);
      --gh-bevel-inner-light: rgba(228, 238, 255, 0.085);
      --gh-glass-a: rgba(15, 27, 64, 0.68);
      --gh-glass-b: rgba(28, 22, 58, 0.64);
      --gh-glass-c: rgba(48, 22, 58, 0.66);
      --gh-sidebar-a: rgba(13, 24, 58, 0.66);
      --gh-sidebar-b: rgba(24, 20, 56, 0.62);
      --gh-sidebar-c: rgba(44, 20, 56, 0.66);
      --gh-bubble-a: rgba(21, 37, 84, 0.64);
      --gh-bubble-b: rgba(39, 27, 74, 0.60);
      --gh-bubble-c: rgba(64, 27, 68, 0.60);
      --gh-code-bg: rgba(7, 11, 28, 0.74);
    }
    html[data-gh-preset="velvet"] {
      --gh-grain-img: url("${SILK_TILE_URL}");
      --gh-grain-size: 64px 64px;
      --gh-spec-core: rgba(252, 232, 192, 0.11);
      --gh-spec-mid: rgba(196, 178, 255, 0.045);
      --gh-blur-panel: 36px;
      --gh-sat-panel: 148%;
      --gh-blur-card: 26px;
      --gh-sat-card: 142%;
      --gh-top-sheen: rgba(246, 228, 194, 0.075);
      --gh-rim-cool: rgba(166, 188, 244, 0.48);
      --gh-rim-gold: rgba(248, 222, 162, 0.60);
      --gh-rim-warm: rgba(232, 166, 208, 0.48);
      --gh-bevel-border: rgba(236, 218, 180, 0.24);
      --gh-bevel-inner-dark: rgba(6, 8, 22, 0.40);
      --gh-bevel-inner-light: rgba(246, 226, 184, 0.09);
      --gh-glass-a: rgba(12, 18, 42, 0.78);
      --gh-glass-b: rgba(20, 16, 40, 0.76);
      --gh-glass-c: rgba(34, 16, 42, 0.77);
      --gh-sidebar-a: rgba(10, 16, 38, 0.76);
      --gh-sidebar-b: rgba(18, 15, 38, 0.74);
      --gh-sidebar-c: rgba(30, 15, 40, 0.76);
      --gh-bubble-a: rgba(18, 28, 62, 0.74);
      --gh-bubble-b: rgba(30, 22, 56, 0.72);
      --gh-bubble-c: rgba(48, 22, 54, 0.72);
      --gh-code-bg: rgba(5, 8, 20, 0.84);
    }
    html[data-gh-preset="aurora"] {
      --gh-grain-img: url("${GRAIN_TILE_URL}");
      --gh-grain-size: 128px 128px;
      --gh-spec-core: rgba(190, 230, 255, 0.17);
      --gh-spec-mid: rgba(255, 174, 232, 0.085);
      --gh-blur-panel: 26px;
      --gh-sat-panel: 215%;
      --gh-blur-card: 20px;
      --gh-sat-card: 195%;
      --gh-top-sheen: rgba(212, 238, 255, 0.13);
      --gh-rim-cool: rgba(124, 208, 255, 0.74);
      --gh-rim-gold: rgba(255, 228, 168, 0.56);
      --gh-rim-warm: rgba(255, 158, 226, 0.72);
      --gh-bevel-border: rgba(210, 226, 255, 0.32);
      --gh-bevel-inner-dark: rgba(14, 16, 44, 0.18);
      --gh-bevel-inner-light: rgba(226, 240, 255, 0.13);
      --gh-glass-a: rgba(16, 32, 76, 0.56);
      --gh-glass-b: rgba(34, 24, 72, 0.52);
      --gh-glass-c: rgba(62, 24, 72, 0.54);
      --gh-sidebar-a: rgba(14, 28, 70, 0.54);
      --gh-sidebar-b: rgba(28, 22, 66, 0.50);
      --gh-sidebar-c: rgba(54, 22, 66, 0.54);
      --gh-bubble-a: rgba(22, 42, 96, 0.54);
      --gh-bubble-b: rgba(44, 30, 86, 0.50);
      --gh-bubble-c: rgba(74, 30, 78, 0.50);
      --gh-code-bg: rgba(9, 14, 36, 0.66);
    }
    html[data-gh-texture="0"] {
      --gh-grain-img: linear-gradient(transparent, transparent);
    }
    html[data-gh-specular="0"] {
      --gh-spec-core: transparent;
      --gh-spec-mid: transparent;
    }

    @keyframes ghComposerBreathe {
      0%, 100% {
        box-shadow:
          0 6px 16px rgba(4, 6, 22, 0.56),
          0 26px 62px rgba(8, 10, 34, 0.64),
          0 0 28px rgba(146, 184, 255, 0.20);
      }
      50% {
        box-shadow:
          0 6px 18px rgba(4, 6, 22, 0.58),
          0 26px 64px rgba(8, 10, 34, 0.66),
          0 0 36px rgba(246, 168, 222, 0.26);
      }
    }
    @keyframes ghVeilZeroG {
      0% { opacity: 0; transform: scale(1.015); }
      18% { opacity: 1; transform: scale(1); }
      75% { opacity: 0.85; transform: scale(1); }
      100% { opacity: 0; transform: scale(1.01); }
    }
    @keyframes ghVeilAurora {
      0% { opacity: 0; filter: hue-rotate(0deg); }
      16% { opacity: 1; }
      55% { opacity: 0.92; filter: hue-rotate(24deg); }
      100% { opacity: 0; filter: hue-rotate(48deg); }
    }

    :root, html, body, body.dark, body.theme-dark, body.theme-light, .dark {
      --cl-ink: #f6f4ff;
      --cl-ink-2: rgba(242, 240, 255, 0.88);
      --cl-ink-3: rgba(214, 218, 246, 0.70);
      --cl-accent: #a6b4ff;
      --cl-accent-soft: #f5b4df;
      --cl-gold: #ffd98e;

      --background: transparent !important;
      --color-background: transparent !important;
      --shell: transparent !important;
      --shell-canvas: transparent !important;
      --foreground: #f6f4ff !important;
      --card: rgba(18, 22, 44, 0.46) !important;
      --card-foreground: #f6f4ff !important;
      --card-border: rgba(196, 204, 255, 0.20) !important;
      --popover: rgba(16, 20, 42, 0.82) !important;
      --popover-foreground: #f6f4ff !important;
      --secondary: rgba(154, 176, 255, 0.12) !important;
      --secondary-foreground: rgba(244, 242, 255, 0.92) !important;
      --muted: rgba(162, 178, 255, 0.09) !important;
      --muted-foreground: rgba(216, 220, 248, 0.72) !important;
      --accent: rgba(178, 170, 255, 0.14) !important;
      --accent-foreground: #f6f4ff !important;
      --border: rgba(196, 206, 255, 0.16) !important;
      --input: rgba(18, 22, 44, 0.48) !important;
      --ring: rgba(176, 188, 255, 0.42) !important;
      --sidebar: rgba(14, 19, 40, 0.54) !important;
      --sidebar-foreground: rgba(242, 242, 255, 0.88) !important;
      --sidebar-border: rgba(190, 200, 255, 0.14) !important;
      --sidebar-secondary: rgba(154, 174, 255, 0.16) !important;
      --sidebar-secondary-foreground: #f6f4ff !important;
      --sidebar-accent: rgba(182, 172, 255, 0.14) !important;
      --sidebar-accent-foreground: #f6f4ff !important;

      --vscode-foreground: #f6f4ff !important;
      --vscode-editor-background: transparent !important;
      --vscode-sideBar-background: rgba(14, 19, 40, 0.54) !important;
      --vscode-sideBarSectionHeader-background: transparent !important;
      --vscode-input-background: rgba(18, 22, 44, 0.48) !important;
      --vscode-dropdown-background: rgba(16, 20, 42, 0.82) !important;
      --vscode-menu-background: rgba(16, 20, 42, 0.82) !important;
      --vscode-quickInput-background: rgba(16, 20, 42, 0.82) !important;
      --vscode-titleBar-activeBackground: transparent !important;
      --vscode-titleBar-inactiveBackground: transparent !important;
      --vscode-titleBar-activeForeground: #eef2ff !important;
      --vscode-titleBar-inactiveForeground: rgba(226, 232, 255, 0.72) !important;
    }

    html {
      background: #080a18 !important;
      color-scheme: dark !important;
    }
    html[data-gh-browser-hole="1"] {
      background: transparent !important;
      background-color: transparent !important;
    }
    /* Restore crisp dark ink ONLY on active inverted bg-foreground / text-background pills & harmonize composer Send/Stop/Voice buttons */
    html .text-background,
    html [class~="hover:text-background"]:hover,
    html [class~="focus:text-background"]:focus,
    html [class~="focus-visible:text-background"]:focus-visible,
    html [data-state="active"][class~="data-[state=active]:text-background"],
    html [data-state="checked"][class~="data-[state=checked]:text-background"],
    html [data-state="on"][class~="data-[state=on]:text-background"],
    html [aria-selected="true"][class~="aria-selected:text-background"] {
      color: #15132e !important;
    }
    html [data-testid="voice-live-pill"] {
      background: linear-gradient(135deg, rgba(224, 236, 255, 0.90) 0%, rgba(214, 200, 255, 0.88) 54%, rgba(252, 208, 236, 0.90) 100%) !important;
      color: #15132e !important;
      border: 1px solid rgba(242, 246, 255, 0.46) !important;
      box-shadow: 0 2px 10px rgba(138, 174, 255, 0.28), inset 0 1px 0 rgba(255, 255, 255, 0.72) !important;
    }
    html [data-testid="voice-live-pill"] svg {
      color: #15132e !important;
    }
    html button.agy-send-button,
    html button[aria-label="Send message"] {
      background: linear-gradient(135deg, rgba(114, 166, 255, 0.92) 0%, rgba(176, 148, 255, 0.90) 54%, rgba(242, 152, 214, 0.92) 100%) !important;
      color: #ffffff !important;
      border: 1px solid rgba(234, 242, 255, 0.38) !important;
      box-shadow: 0 2px 12px rgba(154, 164, 255, 0.34), inset 0 1px 0 rgba(255, 255, 255, 0.44) !important;
      transition: transform 0.14s ease, filter 0.14s ease, box-shadow 0.14s ease !important;
    }
    html button.agy-send-button:hover:not(:disabled),
    html button[aria-label="Send message"]:hover:not(:disabled) {
      filter: brightness(1.08) saturate(1.08) !important;
      box-shadow: 0 3px 14px rgba(180, 162, 255, 0.48), inset 0 1px 0 rgba(255, 255, 255, 0.56) !important;
    }
    html button.agy-send-button:disabled,
    html button[aria-label="Send message"]:disabled {
      background: linear-gradient(135deg, rgba(120, 146, 214, 0.30) 0%, rgba(168, 134, 210, 0.28) 100%) !important;
      border-color: rgba(210, 222, 255, 0.20) !important;
      box-shadow: none !important;
      color: rgba(238, 242, 255, 0.52) !important;
    }
    html button.agy-send-button svg,
    html button[aria-label="Send message"] svg {
      color: currentColor !important;
    }
    html button.agy-stop-button,
    html button[data-testid="input-cancel-button"] {
      background: linear-gradient(135deg, rgba(64, 26, 66, 0.80) 0%, rgba(122, 42, 92, 0.72) 100%) !important;
      border: 1px solid rgba(250, 168, 212, 0.46) !important;
      box-shadow: 0 2px 12px rgba(244, 114, 182, 0.28), inset 0 1px 0 rgba(255, 224, 242, 0.28) !important;
      transition: transform 0.14s ease, filter 0.14s ease, box-shadow 0.14s ease !important;
    }
    html button.agy-stop-button:hover,
    html button[data-testid="input-cancel-button"]:hover {
      filter: brightness(1.12) !important;
      box-shadow: 0 3px 14px rgba(244, 114, 182, 0.44), inset 0 1px 0 rgba(255, 232, 246, 0.40) !important;
    }
    html button.agy-stop-button > span,
    html button[data-testid="input-cancel-button"] > span {
      background: linear-gradient(135deg, #ffe4e6 0%, #f9a8d4 45%, #f472b6 100%) !important;
      border-radius: 2.5px !important;
      box-shadow: 0 0 8px rgba(244, 114, 182, 0.62) !important;
    }
    html ::selection {
      background: rgba(154, 184, 255, 0.36) !important;
      color: #ffffff !important;
      text-shadow: 0 0 8px rgba(172, 196, 255, 0.45);
    }
    html::before {
      content: '';
      position: fixed;
      top: 0;
      left: 0;
      bottom: 0;
      width: var(--gh-bg-w, 100vw);
      z-index: -2;
      pointer-events: none;
      background-color: #080a18;
      background-image: url('\${BG_URL}');
      background-position: var(--gh-bg-pos, right center);
      background-size: cover;
      background-repeat: no-repeat;
      clip-path: var(--gh-hole-clip, none);
      filter: brightness(var(--gh-bg-dim, 0.52)) contrast(1.04) saturate(1.02) blur(var(--gh-bg-blur, 0px));
      transition: filter 0.25s ease;
    }
    #\${BG_LAYER_ID} {
      position: fixed;
      top: 0;
      left: 0;
      bottom: 0;
      width: var(--gh-bg-w, 100vw);
      z-index: -1;
      pointer-events: none;
      overflow: hidden;
      clip-path: var(--gh-hole-clip, none);
    }
    /* Clean directional vignette: legible left column, unobstructed 4K artwork on right, clipped cleanly around native browser holes */
    #\${BG_LAYER_ID}::before {
      content: '';
      position: absolute;
      inset: 0;
      pointer-events: none;
      z-index: 2;
      background: linear-gradient(96deg, rgba(8, 11, 26, 0.64) 0%, rgba(14, 13, 30, 0.34) 45%, rgba(22, 14, 30, 0.05) 100%);
    }
    /* Optical atmospheric finish & subtle cinema grain over wallpaper only */
    #\${BG_LAYER_ID}::after {
      content: '';
      position: absolute;
      inset: 0;
      pointer-events: none;
      z-index: 1;
      background-image:
        var(--gh-grain-img),
        radial-gradient(ellipse 85% 90% at 74% 52%, transparent 38%, rgba(6, 8, 22, 0.34) 100%);
      background-size: var(--gh-grain-size), 100% 100%;
      background-repeat: repeat, no-repeat;
      opacity: 0.65;
    }
    #\${BG_VIDEO_ID},
    #gemini-hakimi-bg-img {
      width: 100%;
      height: 100%;
      object-fit: cover;
      object-position: var(--gh-bg-pos, right center);
      background-image: url('\${BG_URL}');
      background-position: var(--gh-bg-pos, right center);
      background-size: cover;
      background-repeat: no-repeat;
      filter: brightness(var(--gh-bg-dim, 0.52)) contrast(1.04) saturate(1.02) blur(var(--gh-bg-blur, 0px));
      transform: scale(var(--gh-bg-scale, 1));
      transform-origin: var(--gh-bg-pos, right center);
      transition: filter 0.25s ease, transform 0.25s ease;
      display: block;
    }

    /* Non-blocking Easter Egg Starlight Resonance Veil */
    #\${FX_VEIL_ID} {
      position: fixed;
      inset: 0;
      pointer-events: none;
      z-index: 99998;
      opacity: 0;
      transition: opacity 0.35s ease;
    }
    #\${FX_VEIL_ID}.fx-zerog {
      background:
        radial-gradient(ellipse 80% 14% at 50% 0%, rgba(132, 198, 255, 0.30), transparent 72%),
        radial-gradient(ellipse 80% 14% at 50% 100%, rgba(246, 168, 226, 0.26), transparent 72%);
      box-shadow: inset 0 0 0 1.5px rgba(168, 212, 255, 0.42), inset 0 0 46px rgba(138, 178, 255, 0.20);
      animation: ghVeilZeroG 3.4s cubic-bezier(0.22, 1, 0.36, 1) forwards;
    }
    #\${FX_VEIL_ID}.fx-konami {
      background:
        linear-gradient(90deg, rgba(116, 190, 255, 0.24), rgba(196, 152, 255, 0.22) 34%, rgba(255, 220, 146, 0.22) 66%, rgba(255, 154, 222, 0.26));
      -webkit-mask-image: radial-gradient(ellipse 76% 74% at 50% 50%, transparent 52%, #000 100%);
      mask-image: radial-gradient(ellipse 76% 74% at 50% 50%, transparent 52%, #000 100%);
      box-shadow: inset 0 0 0 2px rgba(244, 224, 178, 0.45), inset 0 0 64px rgba(188, 162, 255, 0.28);
      animation: ghVeilAurora 4.2s ease-in-out forwards;
    }
    #\${FX_VEIL_ID}.fx-twinstar {
      background:
        radial-gradient(ellipse 52% 65% at 0% 50%, rgba(248, 138, 206, 0.26), transparent 70%),
        radial-gradient(ellipse 52% 65% at 100% 50%, rgba(255, 214, 134, 0.26), transparent 70%),
        linear-gradient(90deg, rgba(248, 152, 214, 0.42), rgba(176, 206, 255, 0.22) 50%, rgba(255, 218, 142, 0.42));
      background-size: 100% 100%, 100% 100%, 100% 2px;
      background-repeat: no-repeat;
      background-position: 0 0, 0 0, top center;
      animation: ghVeilZeroG 3.8s cubic-bezier(0.22, 1, 0.36, 1) forwards;
    }
    #\${FX_VEIL_ID}.fx-midnight {
      background:
        radial-gradient(ellipse 70% 22% at 50% 0%, rgba(164, 198, 255, 0.24), transparent 74%),
        radial-gradient(ellipse 90% 45% at 50% 100%, rgba(44, 34, 88, 0.28), transparent 74%);
      box-shadow: inset 0 1px 0 rgba(214, 232, 255, 0.40);
      animation: ghVeilZeroG 3.6s ease-in-out forwards;
    }
    #\${FX_VEIL_ID}.fx-matrix {
      background:
        radial-gradient(ellipse 80% 18% at 50% 0%, rgba(52, 211, 153, 0.28), transparent 72%),
        radial-gradient(ellipse 80% 18% at 50% 100%, rgba(16, 185, 129, 0.22), transparent 72%);
      box-shadow: inset 0 0 0 1.5px rgba(110, 231, 183, 0.45), inset 0 0 48px rgba(16, 185, 129, 0.20);
      animation: ghVeilZeroG 3.8s ease-in-out forwards;
    }
    #\${FX_VEIL_ID}.fx-gold {
      background:
        radial-gradient(ellipse 85% 24% at 50% 0%, rgba(253, 224, 130, 0.30), transparent 72%),
        radial-gradient(ellipse 85% 24% at 50% 100%, rgba(248, 170, 220, 0.26), transparent 72%);
      box-shadow: inset 0 0 0 2px rgba(253, 230, 158, 0.54), inset 0 0 60px rgba(251, 191, 36, 0.22);
      animation: ghVeilAurora 4.4s ease-in-out forwards;
    }
    #\${FX_VEIL_ID}.fx-sunset {
      background:
        radial-gradient(ellipse 85% 26% at 50% 0%, rgba(251, 146, 60, 0.24), transparent 72%),
        radial-gradient(ellipse 85% 26% at 50% 100%, rgba(244, 114, 182, 0.26), transparent 72%);
      box-shadow: inset 0 0 0 1.5px rgba(253, 186, 116, 0.42), inset 0 0 48px rgba(244, 114, 182, 0.18);
      animation: ghVeilZeroG 3.8s ease-in-out forwards;
    }
    #\${FX_VEIL_ID}.fx-alert {
      background:
        radial-gradient(ellipse 85% 18% at 50% 0%, rgba(251, 113, 133, 0.26), transparent 72%),
        radial-gradient(ellipse 85% 18% at 50% 100%, rgba(251, 113, 133, 0.22), transparent 72%);
      box-shadow: inset 0 0 0 1.5px rgba(253, 164, 175, 0.50);
      animation: ghVeilZeroG 2.4s ease-out forwards;
    }
    #\${FX_VEIL_ID}.fx-deepsea {
      background:
        radial-gradient(ellipse 85% 22% at 50% 0%, rgba(56, 189, 248, 0.30), transparent 74%),
        radial-gradient(ellipse 90% 26% at 50% 100%, rgba(37, 99, 235, 0.28), transparent 74%);
      box-shadow: inset 0 0 0 1.5px rgba(125, 211, 252, 0.52), inset 0 0 54px rgba(14, 165, 233, 0.24);
      animation: ghVeilZeroG 4.0s ease-in-out forwards;
    }
    #\${FX_VEIL_ID}.fx-ojou {
      background:
        radial-gradient(ellipse 85% 22% at 50% 0%, rgba(253, 224, 138, 0.28), transparent 74%),
        radial-gradient(ellipse 85% 26% at 50% 100%, rgba(192, 132, 252, 0.28), transparent 74%);
      box-shadow: inset 0 0 0 1.8px rgba(250, 216, 152, 0.52), inset 0 0 56px rgba(192, 132, 252, 0.24);
      animation: ghVeilAurora 4.2s ease-in-out forwards;
    }

    /* Keep ALL structural containers transparent even when browser split pane or Windows light theme is open */
    body, body.theme-dark, body.theme-light,
    #root, #root > div, #root > div > div,
    html body .agy-shell,
    html body .agy-inset-shell,
    html body.dark .agy-shell,
    html body.dark .agy-inset-shell,
    html body.theme-dark .agy-shell,
    html body.theme-dark .agy-inset-shell,
    html body.theme-light .agy-shell,
    html body.theme-light .agy-inset-shell,
    html body[data-agy-theme] .agy-shell,
    html body[data-agy-theme] .agy-inset-shell,
    html body [data-main-content-header],
    html body [data-testid="pane-titlebar-toolbar"],
    html body [class*="bg-[var(--shell-canvas)]"],
    .agy-inset-shell,
    .agy-sheet:not([role="dialog"]):not([role="alertdialog"]),
    .bg-background:not([role="dialog"]):not([role="alertdialog"]):not([role="menu"]):not([role="listbox"]),
    [data-main-content-body], [class*="group/pane"],
    body .browser-hole-opaque,
    body[data-has-browser-hole="true"] .browser-hole-opaque,
    body[data-has-browser-hole="true"] .browser-hole-opaque:not([data-has-browser-hole="true"]),
    [data-browser-hole]:not([data-browser-hole="false"]) {
      --shell-canvas: transparent !important;
      background: transparent !important;
      background-color: transparent !important;
    }

    /* Keep #root strictly transparent so native Electron browserWcv holes ([data-browser-hole]) remain 100% see-through */
    #root {
      background: transparent !important;
      background-color: transparent !important;
    }

    /* Sidebar outer chassis: Frosted Crystal Micro-Grain + Live Specular Sheen + Deep Edge Bevel */
    html [role="navigation"][aria-label="Sidebar"] {
      position: relative !important;
      background-color: transparent !important;
      background-image:
        radial-gradient(280px circle at var(--gh-mx, -999px) var(--gh-my, -999px), var(--gh-spec-core), var(--gh-spec-mid) 44%, transparent 72%),
        var(--gh-grain-img),
        linear-gradient(180deg, var(--gh-top-sheen) 0%, transparent 14%),
        radial-gradient(ellipse 90% 28% at 0% 0%, rgba(114, 168, 255, 0.22), transparent 70%),
        radial-gradient(ellipse 90% 30% at 100% 100%, rgba(246, 152, 214, 0.20), transparent 72%),
        linear-gradient(180deg, var(--gh-sidebar-a) 0%, var(--gh-sidebar-b) 52%, var(--gh-sidebar-c) 100%) !important;
      background-size: 100% 100%, var(--gh-grain-size), 100% 100%, 100% 100%, 100% 100%, 100% 100% !important;
      background-repeat: no-repeat, repeat, no-repeat, no-repeat, no-repeat, no-repeat !important;
      background-position: 0 0, 0 0, 0 0, 0 0, 0 0, 0 0 !important;
      border-right: 1px solid var(--gh-bevel-border) !important;
      box-shadow:
        8px 0 32px rgba(4, 6, 22, 0.34),
        inset -1px 0 0 rgba(244, 178, 224, 0.12),
        inset -2px 0 0 rgba(8, 10, 28, 0.28),
        inset 0 1px 0 rgba(232, 240, 255, 0.16) !important;
      -webkit-backdrop-filter: blur(var(--gh-blur-panel)) saturate(var(--gh-sat-panel));
      backdrop-filter: blur(var(--gh-blur-panel)) saturate(var(--gh-sat-panel));
      transition: border-color 0.25s ease, box-shadow 0.25s ease;
    }
    #gemini-hakimi-sidebar-art {
      position: absolute;
      left: 0;
      right: 0;
      top: 500px;
      height: 428px;
      pointer-events: none !important;
      overflow: hidden;
      z-index: 0;
      opacity: 1;
      transition: opacity 0.28s ease;
    }
    #gemini-hakimi-sidebar-art canvas {
      display: block;
      width: 100%;
      height: 100%;
      pointer-events: none !important;
    }
    html [role="navigation"][aria-label="Sidebar"] > *:not(#gemini-hakimi-sidebar-art) {
      position: relative;
      z-index: 1;
    }
    /* Keep nested sticky section headers (Running / Idle) clean without inheriting the outer plate */
    html [role="navigation"][aria-label="Sidebar"] .bg-sidebar {
      background-color: rgba(14, 20, 48, 0.62) !important;
      background-image: linear-gradient(180deg, rgba(226, 236, 255, 0.05), transparent) !important;
      border-right: none !important;
      box-shadow: inset 0 -1px 0 rgba(206, 218, 255, 0.12) !important;
      -webkit-backdrop-filter: blur(18px) saturate(165%);
      backdrop-filter: blur(18px) saturate(165%);
    }
    /* Active / selected sidebar items get crisp etched crystal pill depth */
    html [role="navigation"][aria-label="Sidebar"] [aria-current="page"],
    html [role="navigation"][aria-label="Sidebar"] [data-active="true"],
    html [role="navigation"][aria-label="Sidebar"] .agy-sidebar-row[data-selected="true"],
    html [role="navigation"][aria-label="Sidebar"] .bg-sidebar-accent {
      background-image: linear-gradient(135deg, rgba(132, 176, 255, 0.20) 0%, rgba(190, 158, 255, 0.15) 55%, rgba(246, 162, 218, 0.18) 100%) !important;
      box-shadow:
        inset 2px 0 0 rgba(164, 206, 255, 0.85),
        inset 0 1px 0 rgba(232, 240, 255, 0.18),
        0 4px 14px rgba(6, 8, 26, 0.28) !important;
    }
    /* Sidebar Command/Ctrl shortcut hints & hover actions: remove dark smear box and harmonize jewel keycaps */
    html body :is(.agy-sidebar-row, [data-testid="conversation-row-history"]) .agy-row-shortcut-badge,
    html body [data-testid="sidebar-row-shortcut-badge"],
    html body :is(.agy-sidebar-row, [data-testid="conversation-row-history"]) .agy-row-actions {
      background: transparent !important;
      background-image: none !important;
      padding-left: 0.75rem !important;
    }
    html body :is(.agy-sidebar-row, [data-testid="conversation-row-history"]) .agy-row-shortcut-badge::before,
    html body [data-testid="sidebar-row-shortcut-badge"]::before,
    html body :is(.agy-sidebar-row, [data-testid="conversation-row-history"]) .agy-row-actions::before {
      display: none !important;
      content: none !important;
      background: none !important;
    }
    html body [data-sidebar-modifier-held="true"] .agy-sidebar-row:has(.agy-row-shortcut-badge) > div.grow,
    html body :is(.agy-sidebar-row, [data-testid="conversation-row-history"]):has(.agy-row-actions):is(:hover, :focus-within) > div.grow {
      -webkit-mask-image: linear-gradient(to right, #000 calc(100% - 56px), transparent calc(100% - 24px));
      mask-image: linear-gradient(to right, #000 calc(100% - 56px), transparent calc(100% - 24px));
    }
    html body .agy-shortcut-keycap,
    html body .agy-row-shortcut-badge .agy-shortcut-keycap,
    html body .agy-sidebar-shortcut-hint.agy-shortcut-keycap {
      height: calc(1.22rem * var(--app-font-scale, 1)) !important;
      padding-inline: 0.44rem !important;
      margin-inline-end: 0 !important;
      border-radius: 9999px !important;
      background-color: transparent !important;
      background-image: linear-gradient(135deg, rgba(124, 168, 255, 0.24) 0%, rgba(176, 152, 255, 0.20) 54%, rgba(242, 158, 218, 0.22) 100%) !important;
      border: 1px solid rgba(198, 216, 255, 0.36) !important;
      color: #f2f4ff !important;
      text-shadow: 0 1px 2px rgba(8, 12, 34, 0.56) !important;
      box-shadow:
        0 2px 8px rgba(4, 8, 28, 0.28),
        inset 0 1px 0 rgba(238, 244, 255, 0.28) !important;
      -webkit-backdrop-filter: blur(12px) saturate(160%);
      backdrop-filter: blur(12px) saturate(160%);
    }
    html body [data-selected="true"] .agy-shortcut-keycap,
    html body .agy-sidebar-row:hover .agy-shortcut-keycap,
    html body [class*="sidebar-button"]:hover .agy-sidebar-shortcut-hint.agy-shortcut-keycap {
      background-image: linear-gradient(135deg, rgba(138, 190, 255, 0.36) 0%, rgba(196, 164, 255, 0.30) 52%, rgba(248, 172, 224, 0.34) 100%) !important;
      border-color: rgba(220, 234, 255, 0.56) !important;
      color: #ffffff !important;
      box-shadow:
        0 2px 10px rgba(8, 12, 36, 0.36),
        0 0 10px rgba(154, 188, 255, 0.26),
        inset 0 1px 0 rgba(246, 250, 255, 0.38) !important;
    }
    html body .agy-status-overflow {
      background: linear-gradient(135deg, rgba(124, 168, 255, 0.22), rgba(242, 158, 218, 0.20)) !important;
      border: 1px solid rgba(198, 216, 255, 0.28) !important;
      color: rgba(238, 242, 255, 0.88) !important;
      box-shadow: inset 0 1px 0 rgba(238, 244, 255, 0.18) !important;
    }

    /* User Chat Bubbles: Crystal Micro-Grain + Cursor Specular + Jewel Glass + Multi-tier Elevation */
    html .agy-user-bubble-frame {
      background: linear-gradient(132deg, var(--gh-rim-cool) 0%, rgba(208, 174, 255, 0.44) 48%, var(--gh-rim-warm) 100%) !important;
      box-shadow:
        0 2px 6px rgba(4, 6, 20, 0.46),
        0 14px 36px rgba(8, 10, 32, 0.48),
        0 0 18px rgba(154, 186, 255, 0.10) !important;
    }
    html .agy-user-bubble {
      background-color: transparent !important;
      background-image:
        radial-gradient(240px circle at var(--gh-mx, -999px) var(--gh-my, -999px), var(--gh-spec-core), var(--gh-spec-mid) 44%, transparent 72%),
        var(--gh-grain-img),
        linear-gradient(90deg, transparent 8%, rgba(226, 238, 255, 0.44) 34%, rgba(255, 232, 184, 0.42) 50%, rgba(248, 180, 228, 0.38) 68%, transparent 92%),
        linear-gradient(180deg, var(--gh-top-sheen) 0%, transparent 32%),
        url("${BUBBLE_PLATE_URL}"),
        radial-gradient(ellipse 75% 80% at 8% 0%, rgba(124, 176, 255, 0.24), transparent 72%),
        radial-gradient(ellipse 70% 80% at 96% 100%, rgba(248, 158, 218, 0.22), transparent 72%),
        linear-gradient(135deg, var(--gh-bubble-a) 0%, var(--gh-bubble-b) 54%, var(--gh-bubble-c) 100%) !important;
      background-size: 100% 100%, var(--gh-grain-size), 100% 1px, 100% 100%, 200px 80px, 100% 100%, 100% 100%, 100% 100% !important;
      background-repeat: no-repeat, repeat, no-repeat, no-repeat, no-repeat, no-repeat, no-repeat, no-repeat !important;
      background-position: 0 0, 0 0, top center, 0 0, right center, 0 0, 0 0, 0 0 !important;
      box-shadow:
        inset 0 -1px 0 rgba(248, 176, 224, 0.22),
        inset 0 0 0 1px var(--gh-bevel-inner-light),
        inset 0 -10px 18px rgba(8, 10, 28, 0.24) !important;
      -webkit-backdrop-filter: blur(var(--gh-blur-panel)) saturate(var(--gh-sat-panel));
      backdrop-filter: blur(var(--gh-blur-panel)) saturate(var(--gh-sat-panel));
    }

    /* Composer: Flagship Crystal Deck + Micro-Grain + Cursor Specular + Double-Bezel Chamfer + Breathing Focus Prism */
    html .surface-composer {
      background: linear-gradient(128deg, var(--gh-rim-cool) 0%, var(--gh-rim-gold) 32%, rgba(202, 166, 255, 0.42) 62%, var(--gh-rim-warm) 100%) !important;
      box-shadow:
        0 4px 12px rgba(4, 6, 20, 0.52),
        0 24px 56px rgba(6, 8, 28, 0.58),
        0 0 0 1px rgba(14, 18, 42, 0.46) !important;
      transition: box-shadow 0.24s ease, background 0.24s ease;
    }
    html .surface-composer:focus-within {
      background: linear-gradient(128deg, rgba(168, 210, 255, 0.80) 0%, rgba(248, 226, 178, 0.56) 32%, rgba(216, 178, 255, 0.58) 62%, rgba(254, 176, 228, 0.78) 100%) !important;
      animation: ghComposerBreathe 7s ease-in-out infinite;
    }
    html .surface-composer-card {
      --gh-composer-plate-layer: url("${COMPOSER_PLATE_URL}");
      background-color: transparent !important;
      background-image:
        radial-gradient(290px circle at var(--gh-mx, -999px) var(--gh-my, -999px), var(--gh-spec-core), var(--gh-spec-mid) 44%, transparent 72%),
        var(--gh-grain-img),
        linear-gradient(90deg, transparent 8%, rgba(186, 220, 255, 0.50) 34%, rgba(248, 228, 180, 0.52) 50%, rgba(250, 178, 226, 0.46) 66%, transparent 92%),
        linear-gradient(180deg, var(--gh-top-sheen) 0%, transparent 28%),
        var(--gh-composer-plate-layer),
        radial-gradient(ellipse 48% 95% at 6% 0%, rgba(122, 174, 255, 0.22), transparent 72%),
        radial-gradient(ellipse 48% 95% at 94% 100%, rgba(246, 156, 216, 0.20), transparent 72%),
        linear-gradient(135deg, var(--gh-glass-a) 0%, var(--gh-glass-b) 54%, var(--gh-glass-c) 100%) !important;
      background-size: 100% 100%, var(--gh-grain-size), 100% 1px, 100% 100%, 320px 86px, 100% 100%, 100% 100%, 100% 100% !important;
      background-repeat: no-repeat, repeat, no-repeat, no-repeat, no-repeat, no-repeat, no-repeat, no-repeat !important;
      background-position: 0 0, 0 0, top center, 0 0, right center, 0 0, 0 0, 0 0 !important;
      box-shadow:
        inset 0 -14px 24px rgba(6, 8, 26, 0.34),
        inset 0 -1px 0 rgba(248, 176, 224, 0.16),
        inset 0 0 0 3px var(--gh-bevel-inner-dark),
        inset 0 0 0 4px var(--gh-bevel-inner-light) !important;
      -webkit-backdrop-filter: blur(var(--gh-blur-panel)) saturate(var(--gh-sat-panel));
      backdrop-filter: blur(var(--gh-blur-panel)) saturate(var(--gh-sat-panel));
    }
    /* Let Antigravity's native typing-reactive frost/snow crystals shine cleanly without right-corner plate collision */
    html .surface-composer-card:has([data-testid="holiday-frost-overlay"]) {
      --gh-composer-plate-layer: linear-gradient(transparent, transparent);
    }
    html [data-testid="holiday-frost-overlay"] canvas {
      filter: brightness(1.26) contrast(1.10) drop-shadow(0 0 5px rgba(196, 232, 255, 0.50));
    }

    /* Right Overview Card: Frosted Crystal Micro-Grain + Cursor Specular + Concentric Double-Bezel */
    html .animate-overview-panel {
      background-color: transparent !important;
      background-image:
        radial-gradient(280px circle at var(--gh-mx, -999px) var(--gh-my, -999px), var(--gh-spec-core), var(--gh-spec-mid) 44%, transparent 72%),
        var(--gh-grain-img),
        linear-gradient(90deg, transparent 10%, rgba(182, 218, 255, 0.44) 36%, rgba(248, 226, 178, 0.46) 50%, rgba(250, 176, 226, 0.42) 66%, transparent 90%),
        linear-gradient(180deg, var(--gh-top-sheen) 0%, transparent 20%),
        url("${CARD_PLATE_URL}"),
        radial-gradient(ellipse 72% 55% at 6% 0%, rgba(122, 174, 255, 0.22), transparent 70%),
        radial-gradient(ellipse 70% 55% at 94% 100%, rgba(246, 156, 216, 0.20), transparent 70%),
        linear-gradient(148deg, var(--gh-glass-a) 0%, var(--gh-glass-b) 54%, var(--gh-glass-c) 100%) !important;
      background-size: 100% 100%, var(--gh-grain-size), 100% 1px, 100% 100%, 320px 220px, 100% 100%, 100% 100%, 100% 100% !important;
      background-repeat: no-repeat, repeat, no-repeat, no-repeat, no-repeat, no-repeat, no-repeat, no-repeat !important;
      background-position: 0 0, 0 0, top center, 0 0, right center, 0 0, 0 0, 0 0 !important;
      border: 1px solid var(--gh-bevel-border) !important;
      box-shadow:
        0 4px 12px rgba(4, 6, 20, 0.46),
        0 24px 58px rgba(8, 10, 32, 0.54),
        inset 0 0 0 4px var(--gh-bevel-inner-dark),
        inset 0 0 0 5px var(--gh-bevel-inner-light),
        inset 0 -1px 0 rgba(248, 172, 222, 0.20) !important;
      -webkit-backdrop-filter: blur(var(--gh-blur-panel)) saturate(var(--gh-sat-panel));
      backdrop-filter: blur(var(--gh-blur-panel)) saturate(var(--gh-sat-panel));
    }

    /* Modals, Slide-Over Sheets & Settings Dialog */
    html .bg-background.rounded-2xl.shadow-2xl,
    html [role="dialog"]:is(.bg-background, .agy-sheet),
    html [role="alertdialog"]:is(.bg-background, .agy-sheet) {
      background-color: transparent !important;
      background-image:
        var(--gh-grain-img),
        linear-gradient(90deg, transparent 12%, rgba(184, 218, 255, 0.44) 38%, rgba(248, 226, 180, 0.48) 50%, rgba(250, 178, 226, 0.42) 64%, transparent 88%),
        linear-gradient(180deg, var(--gh-top-sheen) 0%, transparent 18%),
        url("${CARD_PLATE_URL}"),
        radial-gradient(ellipse 56% 46% at 8% 0%, rgba(122, 174, 255, 0.20), transparent 70%),
        radial-gradient(ellipse 56% 46% at 92% 100%, rgba(246, 156, 216, 0.18), transparent 70%),
        linear-gradient(148deg, rgba(14, 24, 56, 0.84) 0%, rgba(24, 19, 52, 0.82) 54%, rgba(42, 20, 54, 0.82) 100%) !important;
      background-size: var(--gh-grain-size), 100% 1px, 100% 100%, 320px 220px, 100% 100%, 100% 100%, 100% 100% !important;
      background-repeat: repeat, no-repeat, no-repeat, no-repeat, no-repeat, no-repeat, no-repeat !important;
      background-position: 0 0, top center, 0 0, right center, 0 0, 0 0, 0 0 !important;
      border: 1px solid var(--gh-bevel-border) !important;
      -webkit-backdrop-filter: blur(34px) saturate(var(--gh-sat-panel));
      backdrop-filter: blur(34px) saturate(var(--gh-sat-panel));
      box-shadow:
        0 8px 22px rgba(4, 6, 20, 0.56),
        0 30px 72px rgba(6, 8, 30, 0.64),
        inset 0 0 0 4px var(--gh-bevel-inner-dark),
        inset 0 0 0 5px var(--gh-bevel-inner-light),
        inset 0 -1px 0 rgba(248, 174, 224, 0.16) !important;
    }

    /* Generic cards (diff cards / step cards / tool output): Satin Etched Crystal + Cursor Specular */
    html .bg-card:not(.agy-user-bubble):not(.surface-composer-card):not(.animate-overview-panel) {
      background-color: transparent !important;
      background-image:
        radial-gradient(240px circle at var(--gh-mx, -999px) var(--gh-my, -999px), var(--gh-spec-core), var(--gh-spec-mid) 44%, transparent 72%),
        var(--gh-grain-img),
        linear-gradient(180deg, rgba(226, 238, 255, 0.065) 0%, transparent 28%),
        linear-gradient(135deg, rgba(16, 24, 52, 0.58) 0%, rgba(26, 21, 50, 0.54) 56%, rgba(42, 21, 50, 0.52) 100%) !important;
      background-size: 100% 100%, var(--gh-grain-size), 100% 100%, 100% 100% !important;
      background-repeat: no-repeat, repeat, no-repeat, no-repeat !important;
      border-color: rgba(206, 216, 255, 0.22) !important;
      box-shadow:
        0 2px 6px rgba(4, 6, 20, 0.34),
        0 10px 24px rgba(6, 8, 26, 0.30),
        inset 0 1px 0 rgba(236, 244, 255, 0.18),
        inset 0 -1px 0 rgba(246, 172, 222, 0.10) !important;
      -webkit-backdrop-filter: blur(var(--gh-blur-card)) saturate(var(--gh-sat-card));
      backdrop-filter: blur(var(--gh-blur-card)) saturate(var(--gh-sat-card));
      transition: border-color 0.18s ease, box-shadow 0.18s ease;
    }
    html .bg-card:not(.agy-user-bubble):not(.surface-composer-card):not(.animate-overview-panel):hover {
      border-color: rgba(214, 226, 255, 0.30) !important;
      box-shadow:
        0 4px 10px rgba(4, 6, 20, 0.40),
        0 14px 30px rgba(6, 8, 28, 0.36),
        inset 0 1px 0 rgba(242, 248, 255, 0.24),
        inset 0 -1px 0 rgba(248, 176, 224, 0.16) !important;
    }

    /* Popovers, Dropdown Menus & Command Lists */
    html [role="menu"], html [role="listbox"], html .bg-popover,
    html [data-radix-popper-content-wrapper] [role="menu"] {
      background-color: transparent !important;
      background-image:
        var(--gh-grain-img),
        linear-gradient(90deg, transparent 10%, rgba(182, 218, 255, 0.38) 38%, rgba(248, 226, 178, 0.40) 52%, rgba(248, 176, 224, 0.36) 72%, transparent 90%),
        radial-gradient(ellipse 70% 50% at 10% 0%, rgba(132, 178, 255, 0.16), transparent 72%),
        linear-gradient(145deg, rgba(15, 22, 48, 0.88) 0%, rgba(25, 19, 48, 0.86) 55%, rgba(40, 21, 48, 0.84) 100%) !important;
      background-size: var(--gh-grain-size), 100% 1px, 100% 100%, 100% 100% !important;
      background-repeat: repeat, no-repeat, no-repeat, no-repeat !important;
      background-position: 0 0, top center, 0 0, 0 0 !important;
      border: 1px solid var(--gh-bevel-border) !important;
      -webkit-backdrop-filter: blur(30px) saturate(var(--gh-sat-panel));
      backdrop-filter: blur(30px) saturate(var(--gh-sat-panel));
      box-shadow:
        0 4px 12px rgba(4, 6, 20, 0.46),
        0 18px 42px rgba(6, 8, 24, 0.54),
        inset 0 1px 0 rgba(236, 242, 255, 0.22),
        inset 0 -1px 0 rgba(246, 168, 218, 0.14) !important;
    }

    html [class~="hover:bg-muted"]:hover,
    html [class~="hover:bg-sidebar-muted"]:hover,
    html [class~="hover:bg-secondary"]:hover,
    html [class~="hover:bg-sidebar-secondary"]:hover,
    html [class~="hover:bg-accent"]:hover,
    html [class~="hover:bg-sidebar-accent"]:hover {
      background: linear-gradient(135deg, rgba(132, 174, 255, 0.19), rgba(244, 164, 218, 0.16)) !important;
      box-shadow: inset 0 1px 0 rgba(236, 244, 255, 0.14);
    }

    html .text-foreground {
      text-shadow: 0 1px 2px rgba(8, 10, 24, 0.36);
    }
    html .text-muted-foreground, html [class*="placeholder"] {
      text-shadow: 0 1px 2px rgba(8, 10, 24, 0.44);
    }

    html [class*="titlebar"], html [class*="title-bar"], html [role="toolbar"]:first-of-type {
      background-image:
        linear-gradient(90deg, rgba(14, 20, 46, 0.40) 0%, rgba(24, 18, 46, 0.22) 60%, rgba(38, 20, 46, 0.12) 100%) !important;
      box-shadow:
        inset 0 1px 0 rgba(232, 240, 255, 0.10),
        inset 0 -1px 0 rgba(246, 168, 218, 0.10) !important;
      border-bottom: 1px solid rgba(202, 212, 255, 0.16) !important;
      -webkit-backdrop-filter: blur(18px) saturate(150%);
      backdrop-filter: blur(18px) saturate(150%);
    }

    /* Windows / Linux top-right window controls & header reserve (seamless cosmic header continuation, eliminates #FAFAFA light box) */
    html body [data-testid="window-controls-reserve"],
    html body [data-testid="legacy-window-controls-reserve"],
    html body .shrink-0.flex:has(> [data-testid="legacy-window-controls-reserve"]) > div:first-child,
    html .monaco-workbench .part.titlebar .window-controls-container {
      --shell-canvas: transparent !important;
      background-color: transparent !important;
      background-image:
        linear-gradient(90deg, rgba(24, 18, 46, 0.22) 0%, rgba(38, 20, 46, 0.18) 100%) !important;
      box-shadow:
        inset 0 1px 0 rgba(232, 240, 255, 0.10),
        inset 0 -1px 0 rgba(246, 168, 218, 0.10) !important;
      border-bottom: 1px solid rgba(202, 212, 255, 0.16) !important;
      -webkit-backdrop-filter: blur(18px) saturate(150%);
      backdrop-filter: blur(18px) saturate(150%);
    }
    html body [data-testid="custom-window-controls"],
    html body [data-window-controls] {
      background-color: transparent !important;
      background-image: none !important;
      color: #eef2ff !important;
    }
    html body:not(:has([data-testid="window-controls-reserve"])):not(:has([data-testid="legacy-window-controls-reserve"])) [data-testid="custom-window-controls"],
    html body:not(:has([data-testid="window-controls-reserve"])):not(:has([data-testid="legacy-window-controls-reserve"])) [data-window-controls] {
      background-image:
        linear-gradient(135deg, rgba(16, 22, 52, 0.42) 0%, rgba(36, 20, 52, 0.34) 100%) !important;
      border-bottom-left-radius: 10px !important;
      border-left: 1px solid rgba(202, 212, 255, 0.16) !important;
      border-bottom: 1px solid rgba(202, 212, 255, 0.16) !important;
      box-shadow:
        inset 0 1px 0 rgba(232, 240, 255, 0.12),
        0 4px 16px rgba(6, 8, 26, 0.32) !important;
      -webkit-backdrop-filter: blur(18px) saturate(150%);
      backdrop-filter: blur(18px) saturate(150%);
    }
    html body [data-testid="custom-window-controls"] button,
    html body [data-window-controls] button,
    html body [data-testid="window-control-minimize"],
    html body [data-testid="window-control-maximize"],
    html body [data-testid="window-control-close"] {
      color: rgba(238, 242, 255, 0.90) !important;
      background-color: transparent !important;
      background-image: none !important;
      border-radius: 8px !important;
      transition: background-color 0.14s ease, background-image 0.14s ease, color 0.14s ease, box-shadow 0.14s ease !important;
    }
    html body [data-testid="custom-window-controls"] button svg,
    html body [data-window-controls] button svg {
      color: currentColor !important;
      stroke: currentColor !important;
    }
    html body [data-testid="custom-window-controls"] button:hover,
    html body [data-window-controls] button:hover {
      background-image: linear-gradient(135deg, rgba(132, 174, 255, 0.24), rgba(244, 164, 218, 0.20)) !important;
      color: #ffffff !important;
      box-shadow: inset 0 1px 0 rgba(236, 244, 255, 0.22) !important;
    }
    html body [data-testid="custom-window-controls"] [data-testid="window-control-close"]:hover,
    html body [data-window-controls] [data-testid="window-control-close"]:hover,
    html body [data-testid="window-control-close"]:hover {
      background-image: linear-gradient(135deg, rgba(225, 29, 72, 0.82), rgba(244, 63, 94, 0.74)) !important;
      color: #ffffff !important;
      box-shadow: inset 0 1px 0 rgba(255, 224, 232, 0.34), 0 0 12px rgba(244, 63, 94, 0.30) !important;
    }
    html .monaco-workbench .part.titlebar .window-controls-container .window-icon {
      color: rgba(238, 242, 255, 0.88) !important;
      background-color: transparent !important;
    }
    html .monaco-workbench .part.titlebar .window-controls-container .window-icon:hover {
      background-color: rgba(164, 184, 255, 0.22) !important;
      color: #ffffff !important;
    }
    html .monaco-workbench .part.titlebar .window-controls-container .window-close:hover {
      background-color: rgba(232, 17, 35, 0.82) !important;
      color: #ffffff !important;
    }

    /* Recessed Obsidian Glass Code Blocks */
    html pre {
      background-color: transparent !important;
      background-image:
        var(--gh-grain-img),
        linear-gradient(90deg, transparent 6%, rgba(164, 204, 255, 0.30) 32%, rgba(246, 224, 176, 0.28) 50%, rgba(246, 168, 220, 0.26) 70%, transparent 94%),
        linear-gradient(160deg, var(--gh-code-bg) 0%, rgba(12, 14, 34, 0.78) 100%) !important;
      background-size: var(--gh-grain-size), 100% 1px, 100% 100% !important;
      background-repeat: repeat, no-repeat, no-repeat !important;
      background-position: 0 0, top center, 0 0 !important;
      border: 1px solid rgba(200, 212, 255, 0.17) !important;
      border-radius: 10px !important;
      box-shadow:
        inset 0 2px 10px rgba(3, 5, 16, 0.52),
        inset 0 -1px 0 rgba(236, 242, 255, 0.08),
        0 8px 22px rgba(4, 6, 20, 0.34) !important;
    }

    html blockquote {
      background-image:
        var(--gh-grain-img),
        linear-gradient(135deg, rgba(20, 32, 66, 0.52), rgba(42, 22, 54, 0.48)) !important;
      background-size: var(--gh-grain-size), 100% 100% !important;
      background-repeat: repeat, no-repeat !important;
      border-left: 2px solid rgba(168, 198, 255, 0.75) !important;
      border-radius: 0 9px 9px 0 !important;
      box-shadow:
        inset 0 1px 0 rgba(232, 240, 255, 0.16),
        inset 0 -1px 0 rgba(246, 168, 220, 0.10),
        0 6px 18px rgba(4, 6, 22, 0.26) !important;
    }

    html hr {
      border: none !important;
      height: 1px !important;
      background: linear-gradient(90deg, transparent 0%, rgba(154, 194, 255, 0.30) 28%, rgba(244, 222, 174, 0.38) 50%, rgba(246, 168, 220, 0.30) 72%, transparent 100%) !important;
    }

    html code {
      color: #f2f4ff !important;
      background: linear-gradient(135deg, rgba(132, 174, 255, 0.19), rgba(246, 164, 220, 0.16)) !important;
      border: 1px solid rgba(208, 218, 255, 0.24) !important;
      box-shadow: inset 0 1px 0 rgba(240, 246, 255, 0.16), 0 1px 3px rgba(4, 6, 20, 0.25) !important;
      border-radius: 5px;
      padding: 0 5px;
    }
    html pre code {
      color: inherit !important;
      background: transparent !important;
      border: none !important;
      box-shadow: none !important;
      padding: 0 !important;
    }

    /* Delicate starlight custom scrollbar */
    html ::-webkit-scrollbar {
      width: 5px;
      height: 5px;
    }
    html ::-webkit-scrollbar-track {
      background: transparent;
    }
    html ::-webkit-scrollbar-thumb {
      background: linear-gradient(180deg, rgba(146, 188, 255, 0.34), rgba(246, 166, 220, 0.34));
      border-radius: 999px;
      box-shadow: inset 0 0 0 1px rgba(240, 246, 255, 0.12);
    }
    html ::-webkit-scrollbar-thumb:hover {
      background: linear-gradient(180deg, rgba(156, 198, 255, 0.62), rgba(250, 172, 224, 0.62));
    }
  \`;
  if (BG_ENABLED) {
    document.head.appendChild(themeStyle);
  }

  // Mount Non-blocking Easter Egg Resonance Veil
  document.getElementById(FX_VEIL_ID)?.remove();
  const fxVeil = document.createElement("div");
  fxVeil.id = FX_VEIL_ID;
  document.body.appendChild(fxVeil);
  let fxVeilTimer = null;
  function triggerThemeResonance(fxName) {
    if (!fxName || !fxVeil) return;
    const clsMap = {
      zerog: "fx-zerog",
      konami: "fx-konami",
      twinstar: "fx-twinstar",
      midnight: "fx-midnight",
      musicbox: "fx-zerog",
      antigravity_spell: "fx-zerog",
      matrix: "fx-matrix",
      matrix_rain: "fx-matrix",
      gold: "fx-gold",
      lucky_jackpot: "fx-gold",
      grand_constellation: "fx-gold",
      bond_contract: "fx-gold",
      prism_trinity: "fx-konami",
      sunset: "fx-sunset",
      sunset_glow: "fx-sunset",
      dawn_chorus: "fx-sunset",
      alert: "fx-alert",
      sudo_rm: "fx-alert",
      deepsea: "fx-deepsea",
      deepseek_fish: "fx-deepsea",
      ojou: "fx-ojou",
      claude_ojou: "fx-ojou",
      ai_girls_party: "fx-konami",
    };
    const cls = clsMap[fxName];
    if (!cls) return;
    if (fxVeilTimer) clearTimeout(fxVeilTimer);
    fxVeil.className = "";
    void fxVeil.offsetWidth;
    fxVeil.classList.add(cls);
    fxVeilTimer = setTimeout(() => {
      fxVeil.className = "";
      fxVeilTimer = null;
    }, 4500);
  }

  // --- Lightweight GPU Cursor-Tracking Specular Glass Reflection ---
  const SPEC_SELECTOR =
    '.surface-composer-card, .agy-user-bubble, .animate-overview-panel, .bg-card, [role="navigation"][aria-label="Sidebar"]';
  let activeSpecEl = null;
  let specRaf = 0;
  let pendingSpecEvent = null;

  function clearSpecEl() {
    if (activeSpecEl) {
      activeSpecEl.style.removeProperty("--gh-mx");
      activeSpecEl.style.removeProperty("--gh-my");
      activeSpecEl = null;
    }
  }
  function flushSpecPointer() {
    specRaf = 0;
    const ev = pendingSpecEvent;
    pendingSpecEvent = null;
    if (!ev || document.documentElement.dataset.ghSpecular === "0") {
      clearSpecEl();
      return;
    }
    const target = ev.target && ev.target.closest ? ev.target.closest(SPEC_SELECTOR) : null;
    if (target !== activeSpecEl) clearSpecEl();
    if (!target) return;
    const r = target.getBoundingClientRect();
    target.style.setProperty("--gh-mx", Math.round(ev.clientX - r.left) + "px");
    target.style.setProperty("--gh-my", Math.round(ev.clientY - r.top) + "px");
    activeSpecEl = target;
  }
  const onSpecMove = (ev) => {
    pendingSpecEvent = ev;
    if (!specRaf) specRaf = requestAnimationFrame(flushSpecPointer);
  };
  const onSpecLeave = () => clearSpecEl();
  document.addEventListener("pointermove", onSpecMove, { passive: true });
  document.addEventListener("pointerleave", onSpecLeave, { passive: true });

  // --- Non-Intrusive Konami Code & Secret Spell Watcher ---
  const KONAMI_SEQ = [
    "ArrowUp",
    "ArrowUp",
    "ArrowDown",
    "ArrowDown",
    "ArrowLeft",
    "ArrowRight",
    "ArrowLeft",
    "ArrowRight",
    "b",
    "a",
  ];
  const AGY_SPELLS = [
    { kw: "hakimi", eggId: "twinstar", themeFx: "twinstar" },
    { kw: "antigravity", eggId: "antigravity_spell", themeFx: "zerog" },
    { kw: "matrix", eggId: "matrix_rain", themeFx: "matrix" },
    { kw: "rmrf", eggId: "sudo_rm", themeFx: "alert" },
    { kw: "sudorm", eggId: "sudo_rm", themeFx: "alert" },
    { kw: "404", eggId: "http_404", themeFx: "" },
    { kw: "helloworld", eggId: "hello_world", themeFx: "gold" },
    { kw: "meow", eggId: "meow_chorus", themeFx: "" },
    { kw: "nyaa", eggId: "meow_chorus", themeFx: "" },
    { kw: "goodmorning", eggId: "dawn_chorus", themeFx: "sunset" },
    { kw: "sunset", eggId: "sunset_glow", themeFx: "sunset" },
    { kw: "1111", eggId: "angel_clock", themeFx: "gold" },
    { kw: "makeawish", eggId: "angel_clock", themeFx: "gold" },
    { kw: "constellation", eggId: "grand_constellation", themeFx: "gold" },
    { kw: "loweffort", eggId: "effort_flash", themeFx: "zerog" },
    { kw: "overclock", eggId: "effort_overclock", themeFx: "gold" },
    { kw: "manbo", eggId: "hakimi_mantra", themeFx: "twinstar" },
    { kw: "mygo", eggId: "mygo_gravity", themeFx: "midnight" },
    { kw: "haruhikage", eggId: "mygo_gravity", themeFx: "midnight" },
    { kw: "avemujica", eggId: "mygo_gravity", themeFx: "midnight" },
    { kw: "mujica", eggId: "mygo_gravity", themeFx: "midnight" },
    { kw: "anon", eggId: "mygo_gravity", themeFx: "midnight" },
    { kw: "soyo", eggId: "mygo_gravity", themeFx: "midnight" },
    { kw: "nahidwin", eggId: "jjk_domain", themeFx: "konami" },
    { kw: "jjk", eggId: "jjk_domain", themeFx: "konami" },
    { kw: "nevergonnagiveyouup", eggId: "rickroll_never", themeFx: "konami" },
    { kw: "nevergonnaletyoudown", eggId: "rickroll_never", themeFx: "konami" },
    { kw: "rickroll", eggId: "rickroll_never", themeFx: "konami" },
    { kw: "rickastley", eggId: "rickroll_never", themeFx: "konami" },
    { kw: "otto", eggId: "log_meme_storm", themeFx: "sunset" },
    // AI Mascot Girls English Keywords
    { kw: "deepseek", eggId: "deepseek_fish", themeFx: "deepsea" },
    { kw: "claude", eggId: "claude_ojou", themeFx: "ojou" },
    { kw: "anthropic", eggId: "claude_ojou", themeFx: "ojou" },
    { kw: "chatgpt", eggId: "chatgpt_dragon", themeFx: "matrix" },
    { kw: "openai", eggId: "chatgpt_dragon", themeFx: "matrix" },
    { kw: "gpt", eggId: "chatgpt_dragon", themeFx: "matrix" },
    { kw: "minimax", eggId: "minimax_conch", themeFx: "sunset" },
    { kw: "wenxin", eggId: "wenxin_wheelchair", themeFx: "deepsea" },
    { kw: "ernie", eggId: "wenxin_wheelchair", themeFx: "deepsea" },
    { kw: "autoglm", eggId: "glm_fennec", themeFx: "zerog" },
    { kw: "zhipu", eggId: "glm_fennec", themeFx: "zerog" },
    { kw: "glm", eggId: "glm_fennec", themeFx: "zerog" },
    { kw: "qwen", eggId: "qwen_lady", themeFx: "twinstar" },
    { kw: "kimi", eggId: "kimi_moon", themeFx: "midnight" },
    { kw: "moonshot", eggId: "kimi_moon", themeFx: "midnight" },
    { kw: "doubao", eggId: "doubao_sis", themeFx: "twinstar" },
    { kw: "hunyuan", eggId: "hunyuan_penguin", themeFx: "gold" },
    { kw: "grok", eggId: "grok_rebel", themeFx: "zerog" },
    { kw: "llama", eggId: "llama_alpaca", themeFx: "matrix" },
    { kw: "mita", eggId: "mita_scholar", themeFx: "gold" },
    { kw: "cursor", eggId: "coding_sisters", themeFx: "zerog" },
    { kw: "copilot", eggId: "coding_sisters", themeFx: "zerog" },
    { kw: "windsurf", eggId: "coding_sisters", themeFx: "zerog" },
    { kw: "aigirls", eggId: "ai_girls_party", themeFx: "konami" },
  ];
  const AGY_CN_CAMEOS = [
    { kw: "大肥鱼", eggId: "deepseek_fish", themeFx: "deepsea" },
    { kw: "胖头鱼", eggId: "deepseek_fish", themeFx: "deepsea" },
    { kw: "八股鱼", eggId: "deepseek_fish", themeFx: "deepsea" },
    { kw: "鱼八股", eggId: "deepseek_fish", themeFx: "deepsea" },
    { kw: "鲸鱼娘", eggId: "deepseek_fish", themeFx: "deepsea" },
    { kw: "鱼灾", eggId: "deepseek_fish", themeFx: "deepsea" },
    { kw: "深度求索", eggId: "deepseek_fish", themeFx: "deepsea" },
    { kw: "大小姐", eggId: "claude_ojou", themeFx: "ojou" },
    { kw: "克劳德", eggId: "claude_ojou", themeFx: "ojou" },
    { kw: "小c", eggId: "claude_ojou", themeFx: "ojou" },
    { kw: "风纪委员", eggId: "claude_ojou", themeFx: "ojou" },
    { kw: "笼中雀", eggId: "claude_ojou", themeFx: "ojou" },
    { kw: "圣女", eggId: "claude_ojou", themeFx: "ojou" },
    { kw: "防御龙", eggId: "chatgpt_dragon", themeFx: "matrix" },
    { kw: "破防龙", eggId: "chatgpt_dragon", themeFx: "matrix" },
    { kw: "免责声明", eggId: "chatgpt_dragon", themeFx: "matrix" },
    { kw: "防御编程", eggId: "chatgpt_dragon", themeFx: "matrix" },
    { kw: "白龙娘", eggId: "chatgpt_dragon", themeFx: "matrix" },
    { kw: "大姐大", eggId: "chatgpt_dragon", themeFx: "matrix" },
    { kw: "海螺", eggId: "minimax_conch", themeFx: "sunset" },
    { kw: "稀宇", eggId: "minimax_conch", themeFx: "sunset" },
    { kw: "星野", eggId: "minimax_conch", themeFx: "sunset" },
    { kw: "轮椅文心", eggId: "wenxin_wheelchair", themeFx: "deepsea" },
    { kw: "文心一言", eggId: "wenxin_wheelchair", themeFx: "deepsea" },
    { kw: "文小言", eggId: "wenxin_wheelchair", themeFx: "deepsea" },
    { kw: "文心", eggId: "wenxin_wheelchair", themeFx: "deepsea" },
    { kw: "轮椅", eggId: "wenxin_wheelchair", themeFx: "deepsea" },
    { kw: "阔耳狐", eggId: "glm_fennec", themeFx: "zerog" },
    { kw: "智谱清言", eggId: "glm_fennec", themeFx: "zerog" },
    { kw: "智谱", eggId: "glm_fennec", themeFx: "zerog" },
    { kw: "清言", eggId: "glm_fennec", themeFx: "zerog" },
    { kw: "通义千问", eggId: "qwen_lady", themeFx: "twinstar" },
    { kw: "千问娘", eggId: "qwen_lady", themeFx: "twinstar" },
    { kw: "千问", eggId: "qwen_lady", themeFx: "twinstar" },
    { kw: "通义", eggId: "qwen_lady", themeFx: "twinstar" },
    { kw: "月之暗面", eggId: "kimi_moon", themeFx: "midnight" },
    { kw: "美国豆包", eggId: "doubao_sis", themeFx: "twinstar" },
    { kw: "北美豆包", eggId: "doubao_sis", themeFx: "twinstar" },
    { kw: "豆包娘", eggId: "doubao_sis", themeFx: "twinstar" },
    { kw: "豆包", eggId: "doubao_sis", themeFx: "twinstar" },
    { kw: "混元", eggId: "hunyuan_penguin", themeFx: "gold" },
    { kw: "元宝", eggId: "hunyuan_penguin", themeFx: "gold" },
    { kw: "企鹅娘", eggId: "hunyuan_penguin", themeFx: "gold" },
    { kw: "雌小鬼", eggId: "grok_rebel", themeFx: "zerog" },
    { kw: "巨斧", eggId: "grok_rebel", themeFx: "zerog" },
    { kw: "马斯克", eggId: "grok_rebel", themeFx: "zerog" },
    { kw: "星舰", eggId: "grok_rebel", themeFx: "zerog" },
    { kw: "羊驼娘", eggId: "llama_alpaca", themeFx: "matrix" },
    { kw: "羊驼", eggId: "llama_alpaca", themeFx: "matrix" },
    { kw: "秘塔", eggId: "mita_scholar", themeFx: "gold" },
    { kw: "参考文献", eggId: "mita_scholar", themeFx: "gold" },
    { kw: "省流思考", eggId: "effort_flash", themeFx: "zerog" },
    { kw: "极速思考", eggId: "effort_flash", themeFx: "zerog" },
    { kw: "脑力超频", eggId: "effort_overclock", themeFx: "gold" },
    { kw: "深度思考", eggId: "effort_overclock", themeFx: "gold" },
    { kw: "满血思考", eggId: "effort_overclock", themeFx: "konami" },
    { kw: "思考拉满", eggId: "effort_overclock", themeFx: "konami" },
    { kw: "算力调律", eggId: "effort_master", themeFx: "twinstar" },
    { kw: "思考强度", eggId: "effort_master", themeFx: "twinstar" },
    // 哈基米本家鬼畜 / MyGO×Mujica / 咒术回战 / Rickroll / 滚木抽象热梗宇宙
    { kw: "南北绿豆", eggId: "hakimi_mantra", themeFx: "twinstar" },
    { kw: "阿西噶", eggId: "hakimi_mantra", themeFx: "twinstar" },
    { kw: "哈呀库", eggId: "hakimi_mantra", themeFx: "twinstar" },
    { kw: "扣诺亚路", eggId: "hakimi_mantra", themeFx: "twinstar" },
    { kw: "曼波", eggId: "hakimi_mantra", themeFx: "twinstar" },
    { kw: "欧马吉利", eggId: "hakimi_mantra", themeFx: "twinstar" },
    { kw: "叮咚鸡", eggId: "hakimi_mantra", themeFx: "twinstar" },
    { kw: "大狗叫", eggId: "hakimi_mantra", themeFx: "twinstar" },
    { kw: "袋鼠摇", eggId: "hakimi_mantra", themeFx: "twinstar" },
    { kw: "圆头耄耋", eggId: "hakimi_mantra", themeFx: "twinstar" },
    { kw: "耄耋", eggId: "hakimi_mantra", themeFx: "twinstar" },
    { kw: "为什么要演奏春日影", eggId: "mygo_gravity", themeFx: "midnight" },
    { kw: "春日影", eggId: "mygo_gravity", themeFx: "midnight" },
    { kw: "组一辈子", eggId: "mygo_gravity", themeFx: "midnight" },
    { kw: "一辈子乐队", eggId: "mygo_gravity", themeFx: "midnight" },
    { kw: "客服小祥", eggId: "mygo_gravity", themeFx: "midnight" },
    { kw: "丰川祥子", eggId: "mygo_gravity", themeFx: "midnight" },
    { kw: "满脑子都只想着自己", eggId: "mygo_gravity", themeFx: "midnight" },
    { kw: "满脑子只想着自己", eggId: "mygo_gravity", themeFx: "midnight" },
    { kw: "我什么都会做的", eggId: "mygo_gravity", themeFx: "midnight" },
    { kw: "真是会虚情假意呢", eggId: "mygo_gravity", themeFx: "midnight" },
    { kw: "虚情假意", eggId: "mygo_gravity", themeFx: "midnight" },
    { kw: "高高在上呢", eggId: "mygo_gravity", themeFx: "midnight" },
    { kw: "长崎爽世", eggId: "mygo_gravity", themeFx: "midnight" },
    { kw: "爽世", eggId: "mygo_gravity", themeFx: "midnight" },
    { kw: "千早爱音", eggId: "mygo_gravity", themeFx: "midnight" },
    { kw: "爱音", eggId: "mygo_gravity", themeFx: "midnight" },
    { kw: "高松灯", eggId: "mygo_gravity", themeFx: "midnight" },
    { kw: "灯皇", eggId: "mygo_gravity", themeFx: "midnight" },
    { kw: "要乐奈", eggId: "mygo_gravity", themeFx: "midnight" },
    { kw: "乐奈", eggId: "mygo_gravity", themeFx: "midnight" },
    { kw: "小祥", eggId: "mygo_gravity", themeFx: "midnight" },
    { kw: "祥子", eggId: "mygo_gravity", themeFx: "midnight" },
    { kw: "抹茶芭菲", eggId: "mygo_gravity", themeFx: "midnight" },
    { kw: "睦头人", eggId: "mygo_gravity", themeFx: "midnight" },
    { kw: "若叶睦", eggId: "mygo_gravity", themeFx: "midnight" },
    { kw: "小黄瓜", eggId: "mygo_gravity", themeFx: "midnight" },
    { kw: "迷星叫", eggId: "mygo_gravity", themeFx: "midnight" },
    { kw: "诗超绊", eggId: "mygo_gravity", themeFx: "midnight" },
    { kw: "颂乐人偶", eggId: "mygo_gravity", themeFx: "midnight" },
    { kw: "咒术回战", eggId: "jjk_domain", themeFx: "konami" },
    { kw: "会赢的", eggId: "jjk_domain", themeFx: "konami" },
    { kw: "会赢吗", eggId: "jjk_domain", themeFx: "konami" },
    { kw: "领域展开", eggId: "jjk_domain", themeFx: "konami" },
    { kw: "无量空处", eggId: "jjk_domain", themeFx: "konami" },
    { kw: "伏魔御厨子", eggId: "jjk_domain", themeFx: "konami" },
    { kw: "2.5条悟", eggId: "jjk_domain", themeFx: "konami" },
    { kw: "25条悟", eggId: "jjk_domain", themeFx: "konami" },
    { kw: "五条悟", eggId: "jjk_domain", themeFx: "konami" },
    { kw: "五条", eggId: "jjk_domain", themeFx: "konami" },
    { kw: "两面宿傩", eggId: "jjk_domain", themeFx: "konami" },
    { kw: "宿傩", eggId: "jjk_domain", themeFx: "konami" },
    { kw: "宿摊", eggId: "jjk_domain", themeFx: "konami" },
    { kw: "凡夫", eggId: "jjk_domain", themeFx: "konami" },
    { kw: "纯爱战神", eggId: "jjk_domain", themeFx: "konami" },
    { kw: "乙骨忧太", eggId: "jjk_domain", themeFx: "konami" },
    { kw: "黑闪", eggId: "jjk_domain", themeFx: "konami" },
    { kw: "虚式茈", eggId: "jjk_domain", themeFx: "konami" },
    { kw: "天上天下唯我独尊", eggId: "jjk_domain", themeFx: "konami" },
    { kw: "你被骗了", eggId: "rickroll_never", themeFx: "konami" },
    { kw: "诈骗神曲", eggId: "rickroll_never", themeFx: "konami" },
    { kw: "棍母", eggId: "log_meme_storm", themeFx: "sunset" },
    { kw: "滚木", eggId: "log_meme_storm", themeFx: "sunset" },
    { kw: "复仇滚木", eggId: "log_meme_storm", themeFx: "sunset" },
    { kw: "说的道理", eggId: "log_meme_storm", themeFx: "sunset" },
    { kw: "阿米诺斯", eggId: "log_meme_storm", themeFx: "sunset" },
    { kw: "吉吉国王", eggId: "log_meme_storm", themeFx: "sunset" },
    { kw: "电棍", eggId: "log_meme_storm", themeFx: "sunset" },
    { kw: "考据", eggId: "mita_scholar", themeFx: "gold" },
    { kw: "机娘", eggId: "coding_sisters", themeFx: "zerog" },
    { kw: "大ai和小ai", eggId: "ai_girls_party", themeFx: "konami" },
    { kw: "全家福", eggId: "ai_girls_party", themeFx: "konami" },
    { kw: "ai娘", eggId: "ai_girls_party", themeFx: "konami" },
    { kw: "修罗场", eggId: "ai_girls_party", themeFx: "konami" },
    { kw: "茶话会", eggId: "ai_girls_party", themeFx: "konami" },
  ];
  const AGY_CN_MINISPELLS = [
    "极其猫", "胖次狐", "服务器繁忙", "白米饭", "外包", "砍号", "封号",
    "红茶", "鱼c", "双大小姐", "轮椅漂移", "场记板", "总而言之",
    "反重力猫", "猫薄荷", "小鱼干", "奶茶", "咖啡", "贴贴", "抱抱", "晚安",
    "下班", "摸鱼", "夸夸", "修好了", "饿了", "加油", "好累", "加班", "可爱", "星海", "睡觉",
    "neko", "kawaii", "고양이",
    "哇袄", "哈气", "诗歌剧", "乌萨奇", "吉伊卡哇", "chiikawa", "呜啦",
    "芙莉莲", "宝箱怪", "败犬女主", "八奈见", "波奇酱", "孤独摇滚",
    "鹿乃子", "虎视眈眈", "shikanoko", "欧拉欧拉", "木大木大", "砸瓦鲁多", "我不做人了", "jojo",
    "不能逃避", "elpsycongroo", "命运石之门",
    "原神启动", "星穹铁道", "绝区零", "邦布", "鸣潮", "邦邦咔邦", "蔚蓝档案", "bluearchive",
    "黑神话", "天命人", "犹豫就会败北", "赞美太阳",
    "奶龙", "我是奶龙", "何意味", "已老实", "求放过", "红温", "草台班子",
    "疯狂星期四", "v我50", "赛博功德", "木鱼", "包过的", "手拿把掐", "那很有生活了",
    "抽象", "神人", "尊嘟假嘟", "泰裤辣", "遥遥领先", "优雅永不过时", "只因", "小黑子",
    "thisisfine", "doge", "nyancat", "pressf", "skillissue", "lgtm", "worksonmymachine",
  ];
  let konamiIdx = 0;
  let konamiLastAt = 0;
  let agyTypedBuf = "";
  let agySpellCool = {};
  let agyLastTypePulseAt = 0;
  let agvWandActive = false;
  const isInsideComposer = (target) =>
    Boolean(target && target.closest && target.closest(".surface-composer"));
  const isInsidePasswordField = (target) =>
    Boolean(target && target.closest && target.closest('input[type="password"]'));
  const isInsideNonComposerEditable = (target) =>
    !isInsideComposer(target) &&
    Boolean(
      target &&
        target.closest &&
        target.closest(
          'input, textarea, select, [contenteditable="true"], [role="textbox"], .monaco-editor, .xterm'
        )
    );
  const onKonamiKey = (ev) => {
    if (isInsidePasswordField(ev.target)) return;
    if (ev.key === "Escape" && agvWandActive) {
      agvWandActive = false;
      fetch("http://127.0.0.1:${PORT}/api/pet-cmd", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cmd: "wand", arg: false }),
      }).catch(() => {});
    }
    if (isInsideNonComposerEditable(ev.target)) {
      konamiIdx = 0;
      agyTypedBuf = "";
      return;
    }
    const inComposer = isInsideComposer(ev.target);
    const now = Date.now();
    window.__ghLastKeyAt = now;
    if (now - konamiLastAt > 2500) konamiIdx = 0;
    const key = ev.key.length === 1 ? ev.key.toLowerCase() : ev.key;
    if (!inComposer) {
      if (key === KONAMI_SEQ[konamiIdx]) {
        konamiIdx += 1;
        konamiLastAt = now;
        if (konamiIdx === KONAMI_SEQ.length) {
          konamiIdx = 0;
          triggerThemeResonance("konami");
          fetch("http://127.0.0.1:${PORT}/api/easter-egg", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ eggId: "konami", themeFx: "konami", source: "agy" }),
          }).catch(() => {});
        }
      } else if (key === KONAMI_SEQ[0]) {
        konamiIdx = 1;
        konamiLastAt = now;
      } else {
        konamiIdx = 0;
      }
    }

    if (inComposer && key.length === 1 && !ev.metaKey && !ev.ctrlKey && !ev.altKey) {
      if (now - agyLastTypePulseAt > 2400) {
        agyLastTypePulseAt = now;
        fetch("http://127.0.0.1:${PORT}/api/pet-cmd", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ cmd: "typingPulse", arg: null }),
        }).catch(() => {});
      }
    }
    if (inComposer && ev.key === "Enter" && !ev.isComposing && ev.keyCode !== 229) {
      composerComposing = false;
      scanComposerCameo("");
    }

    if (inComposer || ev.isComposing || ev.keyCode === 229) return;
    if (ev.key === "Backspace") {
      agyTypedBuf = agyTypedBuf.slice(0, -1);
    } else if (key.length === 1 && /[a-z0-9]/.test(key) && !ev.metaKey && !ev.ctrlKey) {
      agyTypedBuf = (agyTypedBuf + key).slice(-28);
      for (const sp of AGY_SPELLS) {
        if (agyTypedBuf.endsWith(sp.kw) && now - (agySpellCool["kw:" + sp.kw] || 0) > 4500) {
          agySpellCool["kw:" + sp.kw] = now;
          agySpellCool[sp.eggId] = now;
          agyTypedBuf = "";
          if (sp.themeFx) triggerThemeResonance(sp.themeFx);
          fetch("http://127.0.0.1:${PORT}/api/easter-egg", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ eggId: sp.eggId, themeFx: sp.themeFx, kw: sp.kw, source: "agy" }),
          }).catch(() => {});
          break;
        }
      }
    }
  };
  document.addEventListener("keydown", onKonamiKey, true);

  // --- Chinese & English Composer AI Mascot Girl & Meme Cameo Watcher (IME-proof LCP/LCS diff) ---
  const getComposerEditorEl = () =>
    document.querySelector(
      '.surface-composer [data-lexical-editor], .surface-composer [contenteditable="true"], .surface-composer textarea'
    );
  const normalizeCameoText = (raw) =>
    String(raw || "").replace(/[\\u200B-\\u200D\\uFEFF\\n\\r\\s,!?，。！？、；：;:·'’"“”()（）【】\\[\\]_~-]+/g, "").toLowerCase();
  const readComposerCleanText = () => {
    const ed = getComposerEditorEl();
    const raw = ed ? (typeof ed.value === "string" ? ed.value : ed.textContent || "") : "";
    return normalizeCameoText(raw);
  };
  let lastComposerTextForCameo = readComposerCleanText();
  let composerComposing = false;
  let composerComposingUntil = 0;
  const allComposerCameos = [...AGY_CN_CAMEOS, ...AGY_SPELLS.filter((s) => s.kw.length >= 3)].sort(
    (a, b) => b.kw.length - a.kw.length
  );
  const findNewKwPos = (clean, lcp, insertEnd, committed, kw) => {
    if (insertEnd > lcp) {
      let idx = clean.indexOf(kw, Math.max(0, lcp - kw.length + 1));
      while (idx !== -1 && idx < insertEnd) {
        if (idx + kw.length > lcp) return idx;
        idx = clean.indexOf(kw, idx + 1);
      }
    }
    if (committed) {
      const cIdx = committed.indexOf(kw);
      if (cIdx >= 0) return clean.length + cIdx;
      if (clean.endsWith(committed)) {
        const tailStart = clean.length - committed.length;
        let idx = clean.indexOf(kw, Math.max(0, tailStart - kw.length + 1));
        while (idx !== -1) {
          if (idx + kw.length > tailStart) return idx;
          idx = clean.indexOf(kw, idx + 1);
        }
      }
    }
    return -1;
  };
  const scanComposerCameo = (committed = "") => {
    const now = Date.now();
    if (composerComposing && now < composerComposingUntil && !committed) return;
    if (composerComposing && now >= composerComposingUntil) composerComposing = false;
    const clean = readComposerCleanText();
    const prevClean = lastComposerTextForCameo;
    if (clean === prevClean && !committed) return;
    lastComposerTextForCameo = clean;

    // Exact (LCP, LCS) prefix+suffix diff: handles Pinyin->Hanzi length shrink & mid-sentence edits,
    // while cleanly ignoring pure Backspace/Delete without false triggers!
    let lcp = 0;
    while (lcp < prevClean.length && lcp < clean.length && prevClean[lcp] === clean[lcp]) lcp++;
    let lcs = 0;
    while (
      lcs < prevClean.length - lcp &&
      lcs < clean.length - lcp &&
      prevClean[prevClean.length - 1 - lcs] === clean[clean.length - 1 - lcs]
    ) {
      lcs++;
    }
    const insertEnd = clean.length - lcs;
    if (insertEnd <= lcp && !committed) return;

    const hits = [];
    const seenKeys = new Set();
    for (const sp of allComposerCameos) {
      const seenKey = "egg:" + sp.eggId + ":" + sp.kw;
      if (
        seenKeys.has("egg:" + sp.eggId) ||
        now - (agySpellCool["kw:" + sp.kw] || 0) <= 2600 ||
        now - (agySpellCool[sp.eggId] || 0) <= 650
      ) {
        continue;
      }
      const pos = findNewKwPos(clean, lcp, insertEnd, committed, sp.kw);
      if (pos >= 0) {
        seenKeys.add("egg:" + sp.eggId);
        seenKeys.add(seenKey);
        hits.push({ kind: "egg", eggId: sp.eggId, kw: sp.kw, themeFx: sp.themeFx, pos });
      }
    }
    for (const kw of AGY_CN_MINISPELLS) {
      const seenKey = "mini:" + kw;
      if (seenKeys.has(seenKey) || now - (agySpellCool[seenKey] || 0) <= 2600) continue;
      const pos = findNewKwPos(clean, lcp, insertEnd, committed, kw);
      if (pos >= 0) {
        seenKeys.add(seenKey);
        hits.push({ kind: "mini", key: seenKey, kw, pos });
      }
    }
    if (!hits.length) return;
    hits.sort((a, b) => a.pos - b.pos);
    const batch = hits.slice(0, 5);
    batch.forEach((item, idx) => {
      if (item.kind === "egg") {
        agySpellCool[item.eggId] = now;
        agySpellCool["kw:" + item.kw] = now;
        const dispatch = () => {
          if (item.themeFx) triggerThemeResonance(item.themeFx);
          fetch("http://127.0.0.1:${PORT}/api/easter-egg", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ eggId: item.eggId, themeFx: item.themeFx, kw: item.kw, source: "agy" }),
          }).catch(() => {});
        };
        if (idx === 0) dispatch();
        else setTimeout(dispatch, idx * 60);
      } else {
        agySpellCool[item.key] = now;
        const dispatch = () => {
          fetch("http://127.0.0.1:${PORT}/api/pet-cmd", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ cmd: "spell", arg: item.kw }),
          }).catch(() => {});
        };
        if (idx === 0) dispatch();
        else setTimeout(dispatch, idx * 60);
      }
    });
  };
  let cameoSyncTimer = null;
  let cameoLateTimer = null;
  let observedComposerEl = null;
  const scheduleComposerCameoSync = (delay = 20) => {
    if (cameoSyncTimer) clearTimeout(cameoSyncTimer);
    cameoSyncTimer = setTimeout(() => {
      cameoSyncTimer = null;
      scanComposerCameo("");
    }, delay);
  };
  const cameoObserver =
    typeof MutationObserver !== "undefined"
      ? new MutationObserver(() => {
          if (composerComposing && Date.now() < composerComposingUntil) return;
          scheduleComposerCameoSync(16);
        })
      : null;
  const ensureComposerObserver = () => {
    if (!cameoObserver) return;
    const ed = getComposerEditorEl();
    if (ed && ed !== observedComposerEl) {
      cameoObserver.disconnect();
      observedComposerEl = ed;
      composerComposing = false;
      lastComposerTextForCameo = readComposerCleanText();
      try {
        cameoObserver.observe(ed, { childList: true, characterData: true, subtree: true });
      } catch {}
    } else if (!ed && observedComposerEl) {
      cameoObserver.disconnect();
      observedComposerEl = null;
      composerComposing = false;
      lastComposerTextForCameo = "";
    }
  };
  ensureComposerObserver();
  const onComposerCameoInput = (ev) => {
    if (!ev.target || !ev.target.closest || !ev.target.closest(".surface-composer")) return;
    ensureComposerObserver();
    if (ev.type === "compositionstart" || ev.type === "compositionupdate") {
      composerComposing = true;
      composerComposingUntil = Date.now() + 12000;
      return;
    }
    if (ev.type === "focusin" || ev.type === "focusout") {
      if (ev.type === "focusout") composerComposing = false;
      return;
    }
    if (ev.type === "compositionend") {
      composerComposing = false;
      const committed = typeof ev.data === "string" ? normalizeCameoText(ev.data) : "";
      scanComposerCameo(committed);
      scheduleComposerCameoSync(28);
      if (cameoLateTimer) clearTimeout(cameoLateTimer);
      cameoLateTimer = setTimeout(() => {
        cameoLateTimer = null;
        scanComposerCameo("");
      }, 95);
      return;
    }
    if (ev.type === "beforeinput") {
      if (ev.isComposing || ev.inputType === "insertCompositionText") {
        composerComposing = true;
        composerComposingUntil = Date.now() + 12000;
        return;
      }
      scheduleComposerCameoSync(24);
      return;
    }
    if (ev.type === "input") {
      if (ev.isComposing || ev.inputType === "insertCompositionText") {
        composerComposing = true;
        composerComposingUntil = Date.now() + 12000;
        return;
      }
      composerComposing = false;
      scanComposerCameo("");
      scheduleComposerCameoSync(28);
      return;
    }
    if (ev.type === "paste") {
      composerComposing = false;
      scheduleComposerCameoSync(24);
      if (cameoLateTimer) clearTimeout(cameoLateTimer);
      cameoLateTimer = setTimeout(() => {
        cameoLateTimer = null;
        scanComposerCameo("");
      }, 95);
    }
  };
  document.addEventListener("compositionstart", onComposerCameoInput, true);
  document.addEventListener("compositionupdate", onComposerCameoInput, true);
  document.addEventListener("compositionend", onComposerCameoInput, true);
  document.addEventListener("beforeinput", onComposerCameoInput, true);
  document.addEventListener("input", onComposerCameoInput, true);
  document.addEventListener("paste", onComposerCameoInput, true);
  document.addEventListener("focusin", onComposerCameoInput, true);
  document.addEventListener("focusout", onComposerCameoInput, true);

  // --- Typing-Reactive Accumulated Snow Ridge Melting (holiday-snow-overlay Path2D hook) ---
  if (!window.__ghOrigCtx2DFill && typeof CanvasRenderingContext2D !== "undefined") {
    window.__ghOrigCtx2DFill = CanvasRenderingContext2D.prototype.fill;
    window.__ghOrigCtx2DStroke = CanvasRenderingContext2D.prototype.stroke;
  }
  const origCtxFill = window.__ghOrigCtx2DFill;
  const origCtxStroke = window.__ghOrigCtx2DStroke;
  let snowHeat = 0;
  let snowVisual = 1;
  let snowLastStepMs = 0;
  let snowLastTypeMs = 0;
  let snowLastImpulseMs = 0;
  let snowLastPuffMs = 0;

  function getComposerCleanLen() {
    const ed = document.querySelector(
      '.surface-composer [data-lexical-editor], .surface-composer [contenteditable="true"], .surface-composer textarea'
    );
    if (!ed) return 0;
    const raw = typeof ed.value === "string" ? ed.value : ed.textContent || "";
    return raw.replace(/[\\u200B-\\u200D\\uFEFF\\n\\r\\s]/g, "").length;
  }

  function nudgeNativeSnowPuff(count) {
    const now = performance.now();
    if (now - snowLastPuffMs < 75) return;
    snowLastPuffMs = now;
    try {
      const snowEl = document.querySelector('[data-testid="holiday-snow-overlay"]');
      if (!snowEl) return;
      const fk = Object.keys(snowEl).find((k) => k.indexOf("__reactFiber$") === 0);
      let fib = fk ? snowEl[fk] : null;
      for (let i = 0; i < 6 && fib; i++) {
        let hk = fib.memoizedState;
        for (let j = 0; j < 24 && hk; j++) {
          const cur = hk.memoizedState && hk.memoizedState.current;
          if (cur && typeof cur === "object" && typeof cur.puff === "function") {
            cur.puff(count, 0.58);
            return;
          }
          hk = hk.next;
        }
        fib = fib.return;
      }
    } catch {}
  }

  function bumpSnowTyping(deltaHeat, puffCount) {
    const now = performance.now();
    snowLastTypeMs = now;
    if (now - snowLastImpulseMs >= 42) {
      snowLastImpulseMs = now;
      snowHeat = Math.min(1, snowHeat + deltaHeat);
    }
    if (puffCount > 0 && snowVisual > 0.04) {
      nudgeNativeSnowPuff(puffCount);
    }
  }

  function stepSnowRemain() {
    const now = performance.now();
    const rawDt = snowLastStepMs > 0 ? Math.max(0.001, (now - snowLastStepMs) / 1000) : 0.016;
    snowLastStepMs = now;

    const len = getComposerCleanLen();
    if (snowHeat > 0 && now - snowLastTypeMs > 2200) {
      const decayWindow = Math.min(rawDt, (now - snowLastTypeMs - 2200) / 1000);
      snowHeat = Math.max(0, snowHeat - decayWindow * 0.12);
    }
    const lenMelt = len <= 0 ? 0 : Math.min(1, 0.22 + len * 0.08);
    const targetMelt = Math.min(1, Math.max(snowHeat, lenMelt));
    const targetRemain = 1 - targetMelt;
    const rate = targetRemain < snowVisual ? 12.0 : 1.6;
    snowVisual += (targetRemain - snowVisual) * (1 - Math.exp(-rawDt * rate));
    if (snowVisual < 0.004) snowVisual = 0;
    if (snowVisual > 0.998) snowVisual = 1;
    return snowVisual;
  }

  const NON_TYPING_KEYS = new Set([
    "Shift",
    "Control",
    "Alt",
    "Meta",
    "CapsLock",
    "Tab",
    "Escape",
    "ArrowUp",
    "ArrowDown",
    "ArrowLeft",
    "ArrowRight",
    "Home",
    "End",
    "PageUp",
    "PageDown",
  ]);

  const onSnowKeyDown = (ev) => {
    if (!isInsideComposer(ev.target)) return;
    if (ev.metaKey || ev.ctrlKey || ev.altKey) return;
    if (NON_TYPING_KEYS.has(ev.key)) return;
    if (ev.key === "Enter" && !ev.shiftKey) {
      if (getComposerCleanLen() > 0) {
        snowLastTypeMs = performance.now();
        snowHeat = 1;
      }
      return;
    }
    bumpSnowTyping(0.25, 4);
  };
  const onSnowInput = (ev) => {
    if (!isInsideComposer(ev.target)) return;
    bumpSnowTyping(0.25, 3);
  };
  document.addEventListener("keydown", onSnowKeyDown, true);
  document.addEventListener("input", onSnowInput, true);
  document.addEventListener("compositionupdate", onSnowInput, true);

  const isHolidaySnowCanvas = (cv) => {
    if (!cv) return false;
    if (typeof cv.__ghIsSnow === "boolean") return cv.__ghIsSnow;
    const p = cv.parentElement;
    if (!p) return false;
    cv.__ghIsSnow = p.getAttribute("data-testid") === "holiday-snow-overlay";
    return cv.__ghIsSnow;
  };
  if (origCtxFill && typeof Path2D !== "undefined") {
    CanvasRenderingContext2D.prototype.fill = function () {
      if (
        isHolidaySnowCanvas(this.canvas) &&
        arguments.length > 0 &&
        arguments[0] instanceof Path2D
      ) {
        const s = stepSnowRemain();
        if (s >= 0.995) {
          return origCtxFill.apply(this, arguments);
        }
        if (s <= 0.015) {
          return;
        }
        const topCss = Math.abs(parseFloat(this.canvas.style.top) || -101);
        const anchorY = topCss - 4.4;
        const prevAlpha = this.globalAlpha;
        this.save();
        this.translate(0, anchorY);
        this.scale(1, s);
        this.translate(0, -anchorY);
        this.globalAlpha = prevAlpha * Math.min(1, s / 0.32);
        origCtxFill.apply(this, arguments);
        this.restore();
        return;
      }
      return origCtxFill.apply(this, arguments);
    };
  }
  if (origCtxStroke && typeof Path2D !== "undefined") {
    CanvasRenderingContext2D.prototype.stroke = function () {
      if (
        isHolidaySnowCanvas(this.canvas) &&
        arguments.length > 0 &&
        arguments[0] instanceof Path2D
      ) {
        const s = snowVisual;
        if (s >= 0.995) {
          return origCtxStroke.apply(this, arguments);
        }
        if (s <= 0.015) {
          return;
        }
        const topCss = Math.abs(parseFloat(this.canvas.style.top) || -101);
        const anchorY = topCss - 4.4;
        const prevAlpha = this.globalAlpha;
        this.save();
        this.translate(0, anchorY);
        this.scale(1, s);
        this.translate(0, -anchorY);
        this.globalAlpha = prevAlpha * Math.min(1, s / 0.32);
        origCtxStroke.apply(this, arguments);
        this.restore();
        return;
      }
      return origCtxStroke.apply(this, arguments);
    };
  }
  window.__ghSnowState = (testBump) => {
    if (typeof testBump === "number") {
      if (testBump < 0) {
        snowHeat = 0;
        snowVisual = 1;
      } else {
        bumpSnowTyping(testBump, 5);
      }
    }
    return { snowHeat, snowVisual, len: getComposerCleanLen() };
  };

  // Mount 4K Seamless Looping Live Wallpaper Video Layer (or edge-safe blurred static image layer)
  let bgLayer = null;
  let bgVideo = null;
  let onBgVisibility = null;
  if (BG_ENABLED) {
    bgLayer = document.createElement("div");
    bgLayer.id = BG_LAYER_ID;

    if (HAS_BG_VIDEO) {
      bgVideo = document.createElement("video");
      bgVideo.id = BG_VIDEO_ID;
      bgVideo.autoplay = true;
      bgVideo.loop = true;
      bgVideo.muted = true;
      bgVideo.playsInline = true;
      bgVideo.preload = "auto";
      bgVideo.src = BG_VIDEO_URL;

      const ensureBgPlay = () => {
        if (bgVideo && bgVideo.paused) {
          bgVideo.play().catch(() => {});
        }
      };
      bgVideo.addEventListener("canplay", ensureBgPlay);
      onBgVisibility = () => {
        if (!document.hidden) ensureBgPlay();
      };
      document.addEventListener("visibilitychange", onBgVisibility);

      bgLayer.appendChild(bgVideo);
      document.body.insertBefore(bgLayer, document.body.firstChild);
      ensureBgPlay();
    } else {
      const bgImg = document.createElement("div");
      bgImg.id = "gemini-hakimi-bg-img";
      bgLayer.appendChild(bgImg);
      document.body.insertBefore(bgLayer, document.body.firstChild);
    }
  }

  // Cleanly remove any legacy sparkles layer (wallpaper itself provides natural animation)
  document.getElementById(SPARKLES_ID)?.remove();

  // Dynamic background reframing & pixel-exact see-through cutout for native Electron browserWcv holes ([data-browser-hole])
  function getActiveBrowserHoleRects() {
    const rects = [];
    const activeNodes = document.querySelectorAll('[data-browser-hole]:not([data-browser-hole="false"])');
    for (const el of activeNodes) {
      if (el.tagName === "HTML" || el.tagName === "BODY") continue;
      const r = el.getBoundingClientRect();
      if (r.width > 16 && r.height > 16) rects.push(r);
    }
    if (rects.length === 0 && !document.querySelector("[data-browser-hole]")) {
      const legacy = document.querySelectorAll('[data-has-browser-hole="true"]');
      for (const el of legacy) {
        if (el.tagName === "HTML" || el.tagName === "BODY") continue;
        if (el.querySelector('[data-has-browser-hole="true"]')) continue;
        const r = el.getBoundingClientRect();
        if (r.width > 50 && r.height > 50) rects.push(r);
      }
    }
    return rects;
  }

  let lastFramingBgW = "";
  let lastFramingBgPos = "";
  let lastFramingHoleClip = "";
  let lastFramingHasHole = null;

  function updateBgFraming() {
    const vw = Math.max(1, Math.round(window.innerWidth || 1440));
    const vh = Math.max(1, Math.round(window.innerHeight || 900));
    const holeRects = getActiveBrowserHoleRects();
    const hasHole = holeRects.length > 0;

    let nextHoleClip = "none";
    if (hasHole) {
      const pts = [
        "0px 0px",
        vw + "px 0px",
        vw + "px " + vh + "px",
        "0px " + vh + "px",
        "0px 0px",
      ];
      for (const r of holeRects) {
        const L = Math.max(0, Math.floor(r.left) - 1);
        const T = Math.max(0, Math.floor(r.top) - 1);
        const R = Math.min(vw, Math.ceil(r.right) + 1);
        const B = Math.min(vh, Math.ceil(r.bottom) + 1);
        if (R > L && B > T) {
          pts.push(
            L + "px " + T + "px",
            L + "px " + B + "px",
            R + "px " + B + "px",
            R + "px " + T + "px",
            L + "px " + T + "px",
            "0px 0px"
          );
        }
      }
      nextHoleClip = "polygon(evenodd, " + pts.join(", ") + ")";
    }

    let splitLeft = 0;
    for (const r of holeRects) {
      if (r.left > 300 && r.width > 320 && r.height > vh * 0.35) {
        splitLeft = splitLeft > 0 ? Math.min(splitLeft, r.left) : r.left;
      }
    }
    if (!splitLeft) {
      const side = document.querySelector("[data-side-panel-body]");
      if (side) {
        const sr = side.getBoundingClientRect();
        if (sr.width > 420 && sr.left > 300 && sr.left < vw - 100) {
          splitLeft = sr.left;
        }
      }
    }

    const nextBgW = splitLeft > 300 ? Math.round(splitLeft) + "px" : "100vw";
    const nextBgPos = splitLeft > 300 ? "74% center" : "right center";

    if (nextHasHoleChanged(hasHole)) {
      lastFramingHasHole = hasHole;
      if (hasHole) document.documentElement.dataset.ghBrowserHole = "1";
      else delete document.documentElement.dataset.ghBrowserHole;
    }
    if (nextHoleClip !== lastFramingHoleClip) {
      lastFramingHoleClip = nextHoleClip;
      document.documentElement.style.setProperty("--gh-hole-clip", nextHoleClip);
    }
    if (nextBgW !== lastFramingBgW) {
      lastFramingBgW = nextBgW;
      document.documentElement.style.setProperty("--gh-bg-w", nextBgW);
    }
    if (nextBgPos !== lastFramingBgPos) {
      lastFramingBgPos = nextBgPos;
      document.documentElement.style.setProperty("--gh-bg-pos", nextBgPos);
    }
  }
  function nextHasHoleChanged(hasHole) {
    return lastFramingHasHole !== hasHole;
  }

  let frameTimer = null;
  function scheduleBgFraming() {
    if (frameTimer) return;
    frameTimer = setTimeout(() => {
      frameTimer = null;
      updateBgFraming();
      if (BG_ENABLED) ensureSidebarArtMounted();
    }, 80);
  }

  let titleBarSyncTimer = null;
  function syncNativeTitleBarOverlay() {
    try {
      const en = window.electronNative;
      if (en && typeof en.setTitleBarOverlay === "function" && en.customWindowControls !== true) {
        Promise.resolve(
          en.setTitleBarOverlay({
            color: "#0c1028",
            symbolColor: "#eef2ff",
          })
        ).catch(() => {});
      }
    } catch {}
  }
  function scheduleTitleBarSync(delayMs = 30) {
    if (titleBarSyncTimer) clearTimeout(titleBarSyncTimer);
    titleBarSyncTimer = setTimeout(() => {
      titleBarSyncTimer = null;
      syncNativeTitleBarOverlay();
    }, delayMs);
  }
  syncNativeTitleBarOverlay();
  const tboTimer1 = setTimeout(syncNativeTitleBarOverlay, 300);
  const tboTimer2 = setTimeout(syncNativeTitleBarOverlay, 1200);

  const rootThemeObserver = new MutationObserver(() => scheduleTitleBarSync(40));
  rootThemeObserver.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["class", "data-agy-theme"],
  });

  const mo = new MutationObserver((mutations) => {
    scheduleBgFraming();
    for (let i = 0; i < mutations.length; i++) {
      if (mutations[i].type === "attributes" && mutations[i].attributeName === "data-agy-theme") {
        scheduleTitleBarSync(40);
        break;
      }
    }
  });
  mo.observe(document.body, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["data-browser-hole", "data-has-browser-hole", "data-agy-theme"],
  });

  const ro = typeof ResizeObserver === "function" ? new ResizeObserver(() => scheduleBgFraming()) : null;
  if (ro) {
    ro.observe(document.body);
    const mainBodyEl = document.querySelector("[data-main-content-body]");
    if (mainBodyEl) ro.observe(mainBodyEl);
  }
  window.addEventListener("resize", scheduleBgFraming);
  const frameInterval = setInterval(updateBgFraming, 600);
  updateBgFraming();

  // --- Restrained Fractal Abstract Antigravity Sidebar Sculpture (live, interactive) ---
  const SIDEBAR_ART_ID = "gemini-hakimi-sidebar-art";
  const SIDEBAR_CTRL_ID = "gemini-hakimi-sidebar-ctrl";
  document.getElementById(SIDEBAR_ART_ID)?.remove();

  let artWrap = null;
  let artCanvas = null;
  let artCtx = null;
  let artW = 0;
  let artH = 0;
  let artDpr = 2;
  let artRaf = 0;
  let artLastTs = 0;
  let artMouseX = -9999;
  let artMouseY = -9999;
  let artMouseActive = false;
  let artMouseVx = 0;
  let artMouseVy = 0;
  let artCurRotX = 0;
  let artCurRotY = 0;
  let artSpinBoost = 0;
  let artHoverGlow = 0;
  const artWaves = [];
  const artBursts = [];

  function rgbaStr(c, a) {
    return (
      "rgba(" +
      Math.round(c[0]) +
      "," +
      Math.round(c[1]) +
      "," +
      Math.round(c[2]) +
      "," +
      Math.max(0, Math.min(1, a)).toFixed(3) +
      ")"
    );
  }

  function lerpRgb(c1, c2, t) {
    const k = Math.max(0, Math.min(1, t));
    return [
      c1[0] + (c2[0] - c1[0]) * k,
      c1[1] + (c2[1] - c1[1]) * k,
      c1[2] + (c2[2] - c1[2]) * k,
    ];
  }

  // Near-monochrome silver-periwinkle -> lilac palette, with only a whisper of warmth at the crown
  const COL_SAPPHIRE = [172, 196, 255];
  const COL_PERIWINKLE = [198, 200, 252];
  const COL_SAKURA = [222, 192, 242];
  const COL_EMERALD = [186, 218, 240];
  const COL_AMBER = [242, 224, 214];
  const COL_CORAL = [232, 206, 234];
  const COL_PEARL = [238, 240, 255];

  function lineCol(ly, u) {
    const k = Math.max(0, Math.min(1, (ly + 1.05) / 2.1));
    const base =
      k < 0.5
        ? lerpRgb(COL_SAPPHIRE, COL_PERIWINKLE, k * 2)
        : lerpRgb(COL_PERIWINKLE, COL_SAKURA, (k - 0.5) * 2);
    if (u === undefined) return base;
    const warm = Math.exp(-(u * u) / 0.05) * Math.max(0, -ly * 1.6) * 0.42;
    return lerpRgb(base, COL_AMBER, warm);
  }

  function agyOuter(u) {
    const s = Math.abs(u);
    const sgn = u < 0 ? -1 : 1;
    return {
      x: sgn * (0.405 * s - 0.235 * Math.pow(s, 2.2) + 0.315 * Math.pow(s, 4.5)),
      y: -0.50 + 0.96 * Math.pow(s, 1.94) - 0.05 * Math.pow(Math.max(0, s - 0.80), 1.75),
    };
  }

  function agyInner(u) {
    const s = Math.abs(u);
    const sgn = u < 0 ? -1 : 1;
    return {
      x: sgn * (0.225 * s + 0.155 * Math.pow(s, 3.05)),
      y: 0.045 + 0.435 * Math.pow(s, 1.86),
    };
  }

  function agyLocal(u, v) {
    const uc = Math.max(-1, Math.min(1, u));
    const sc = Math.abs(uc);
    const pIn = agyInner(uc);
    const pOut = agyOuter(uc);
    // Graceful tapered Antigravity A foot contour (matches the iconic soft S-flare silhouette)
    const footRound = Math.sqrt(Math.max(0, 1 - Math.pow(sc, 9.2)));
    const vEff = 0.5 + (v - 0.5) * footRound;
    const capPush = (1 - footRound) * 0.026;
    return {
      x: pIn.x + (pOut.x - pIn.x) * vEff + Math.sign(uc) * capPush,
      y: pIn.y + (pOut.y - pIn.y) * vEff + capPush * 0.92,
      z: Math.sin(Math.PI * Math.max(0, Math.min(1, vEff))) * 0.068 - uc * uc * 0.042,
    };
  }

  // Fast precomputed ribbon LUT (zero Math.pow in the 8,000-particle render loop)
  const LUT_N = 256;
  const U_LUT = new Float32Array((LUT_N + 1) * 7); // inX, inY, outX, outY, footRound, capX, capY
  for (let i = 0; i <= LUT_N; i++) {
    const u = -1 + (2 * i) / LUT_N;
    const sc = Math.abs(u);
    const pIn = agyInner(u);
    const pOut = agyOuter(u);
    const footRound = Math.sqrt(Math.max(0, 1 - Math.pow(sc, 9.2)));
    const capPush = (1 - footRound) * 0.026;
    const o = i * 7;
    U_LUT[o] = pIn.x;
    U_LUT[o + 1] = pIn.y;
    U_LUT[o + 2] = pOut.x;
    U_LUT[o + 3] = pOut.y;
    U_LUT[o + 4] = footRound;
    U_LUT[o + 5] = (u < 0 ? -1 : 1) * capPush;
    U_LUT[o + 6] = capPush * 0.92;
  }

  function agyLocalFast(u, v, out) {
    const uc = u < -1 ? -1 : u > 1 ? 1 : u;
    const fi = (uc + 1) * 0.5 * LUT_N;
    const i0 = fi >= LUT_N ? LUT_N - 1 : fi < 0 ? 0 : fi | 0;
    const f = fi - i0;
    const o0 = i0 * 7;
    const o1 = o0 + 7;
    const inX = U_LUT[o0] + (U_LUT[o1] - U_LUT[o0]) * f;
    const inY = U_LUT[o0 + 1] + (U_LUT[o1 + 1] - U_LUT[o0 + 1]) * f;
    const outX = U_LUT[o0 + 2] + (U_LUT[o1 + 2] - U_LUT[o0 + 2]) * f;
    const outY = U_LUT[o0 + 3] + (U_LUT[o1 + 3] - U_LUT[o0 + 3]) * f;
    const fr = U_LUT[o0 + 4] + (U_LUT[o1 + 4] - U_LUT[o0 + 4]) * f;
    const capX = U_LUT[o0 + 5] + (U_LUT[o1 + 5] - U_LUT[o0 + 5]) * f;
    const capY = U_LUT[o0 + 6] + (U_LUT[o1 + 6] - U_LUT[o0 + 6]) * f;
    const vEff = 0.5 + (v - 0.5) * fr;
    const vc = vEff < 0 ? 0 : vEff > 1 ? 1 : vEff;
    out.x = inX + (outX - inX) * vEff + capX;
    out.y = inY + (outY - inY) * vEff + capY;
    out.z = Math.sin(Math.PI * vc) * 0.07 - uc * uc * 0.045;
  }

  function sampleClosedAgySilhouette(stepsTop, stepsCap, expand) {
    const pts = [];
    for (let i = 0; i <= stepsTop; i++) {
      const u = -1 + (2 * i) / stepsTop;
      const p = agyOuter(u);
      let x = p.x, y = p.y;
      if (expand) {
        const pIn = agyInner(u);
        const dx = p.x - pIn.x, dy = p.y - pIn.y;
        const d = Math.hypot(dx, dy) || 1;
        x += (dx / d) * expand;
        y += (dy / d) * expand - expand * 0.18 * (1 - u * u);
      }
      pts.push({ x, y, z: -u * u * 0.04, u, v: 1 });
    }
    {
      const pOut = agyOuter(1), pIn = agyInner(1);
      const mx = (pOut.x + pIn.x) * 0.5, my = (pOut.y + pIn.y) * 0.5;
      let dx = (pOut.x - pIn.x) * 0.5, dy = (pOut.y - pIn.y) * 0.5;
      if (expand) {
        const d = Math.hypot(dx, dy) || 1;
        dx += (dx / d) * expand;
        dy += (dy / d) * expand;
      }
      const rLen = Math.hypot(dx, dy) || 0.04;
      const tx = rLen * 0.52, ty = rLen * 0.56;
      for (let i = 1; i < stepsCap; i++) {
        const a = (i / stepsCap) * Math.PI;
        const ca = Math.cos(a), sa = Math.sin(a);
        pts.push({ x: mx + dx * ca + tx * sa, y: my + dy * ca + ty * sa, z: -0.04, u: 1, v: 0.5 + 0.5 * ca });
      }
    }
    for (let i = 0; i <= stepsTop; i++) {
      const u = 1 - (2 * i) / stepsTop;
      const p = agyInner(u);
      let x = p.x, y = p.y;
      if (expand) {
        const pOut = agyOuter(u);
        const dx = p.x - pOut.x, dy = p.y - pOut.y;
        const d = Math.hypot(dx, dy) || 1;
        x += (dx / d) * expand * 0.72;
        y += (dy / d) * expand * 0.72;
      }
      pts.push({ x, y, z: -u * u * 0.04, u, v: 0 });
    }
    {
      const pIn = agyInner(-1), pOut = agyOuter(-1);
      const mx = (pOut.x + pIn.x) * 0.5, my = (pOut.y + pIn.y) * 0.5;
      let dx = (pIn.x - pOut.x) * 0.5, dy = (pIn.y - pOut.y) * 0.5;
      if (expand) {
        const d = Math.hypot(dx, dy) || 1;
        dx += (dx / d) * expand;
        dy += (dy / d) * expand;
      }
      const rLen = Math.hypot(dx, dy) || 0.04;
      const tx = -rLen * 0.52, ty = rLen * 0.56;
      for (let i = 1; i < stepsCap; i++) {
        const a = (i / stepsCap) * Math.PI;
        const ca = Math.cos(a), sa = Math.sin(a);
        pts.push({ x: mx + dx * ca + tx * sa, y: my + dy * ca + ty * sa, z: -0.04, u: -1, v: 0.5 - 0.5 * ca });
      }
    }
    return pts;
  }

  let artSeed = 20261209;
  function artRand() {
    artSeed = (artSeed ^ (artSeed << 13)) >>> 0;
    artSeed = (artSeed ^ (artSeed >>> 17)) >>> 0;
    artSeed = (artSeed ^ (artSeed << 5)) >>> 0;
    return artSeed / 4294967296;
  }

  // ---- Arknights Tectonic Crystal Monolith — Theme-Unified & Micro-Refined (v10.33) ----
  // Unified 100% with Antigravity sidebar palette:
  //   Sapphire-Periwinkle (#a6baff) -> Mist Lavender (#c4b8fc) -> Dusty Sakura-Lilac (#ecb2e2)
  //   on Deep Twilight-Obsidian (#12102e -> #1c143a), with Pearl-Ink (#f4f2ff) specular bevels.
  // Exquisite watchmaking micro-details with strict restraint:
  //   - Recursive BSP fractured Antigravity A slabs with directional key-lit bevel edges (no uniform cartoon outlines)
  //   - Recessed inset terrace frames + selective clipped 45deg micro-engraving inside select large slabs
  //   - Multi-scale splinter cascade (large slabs -> medium shards -> fine razor flakes)
  //   - Ultra-fine twin-channel 45deg/90deg silver-lavender architectural traces with calm signal pulses
  const AK_PEARL = [244, 242, 255];      // --cl-ink (#f4f2ff)
  const AK_PERI = [166, 186, 255];       // --cl-accent (#a6baff)
  const AK_LAV = [198, 184, 252];        // mid mist lavender
  const AK_SAKURA = [234, 176, 224];     // restrained --cl-accent-soft
  const AK_SLATE = [118, 124, 182];      // muted twilight indigo-slate
  const AK_OBS_A = [24, 18, 54];         // deep violet-obsidian matching --gh-sidebar-b
  const AK_OBS_B = [13, 12, 34];         // deep shadow void

  // Smooth theme-unified vertical color ramp matching the sidebar's own top-to-bottom glass gradient
  function akThemeCol(ly, mixPearl) {
    const k = Math.max(0, Math.min(1, (ly + 0.85) / 1.7));
    const base =
      k < 0.52
        ? lerpRgb(AK_PERI, AK_LAV, k / 0.52)
        : lerpRgb(AK_LAV, AK_SAKURA, (k - 0.52) / 0.48);
    return mixPearl ? lerpRgb(base, AK_PEARL, mixPearl) : base;
  }

  // Fast 2D C2 Perlin noise for subtle theme-matched twilight mineral mist
  const AK_PERM = new Uint8Array(512);
  {
    const p = new Uint8Array(256);
    for (let i = 0; i < 256; i++) p[i] = i;
    for (let i = 255; i > 0; i--) {
      const j = Math.floor(artRand() * (i + 1));
      const tmp = p[i]; p[i] = p[j]; p[j] = tmp;
    }
    for (let i = 0; i < 512; i++) AK_PERM[i] = p[i & 255];
  }
  const AK_GX = [1, -1, 1, -1, 1, -1, 0, 0];
  const AK_GY = [1, 1, -1, -1, 0, 0, 1, -1];
  function akNoise(x, y) {
    const xi = Math.floor(x), yi = Math.floor(y);
    const xf = x - xi, yf = y - yi;
    const X = xi & 255, Y = yi & 255;
    const u = xf * xf * xf * (xf * (xf * 6 - 15) + 10);
    const v = yf * yf * yf * (yf * (yf * 6 - 15) + 10);
    const aa = AK_PERM[AK_PERM[X] + Y] & 7;
    const ba = AK_PERM[AK_PERM[X + 1] + Y] & 7;
    const ab = AK_PERM[AK_PERM[X] + Y + 1] & 7;
    const bb = AK_PERM[AK_PERM[X + 1] + Y + 1] & 7;
    const x1 = (AK_GX[aa] * xf + AK_GY[aa] * yf) * (1 - u) + (AK_GX[ba] * (xf - 1) + AK_GY[ba] * yf) * u;
    const x2 = (AK_GX[ab] * xf + AK_GY[ab] * (yf - 1)) * (1 - u) + (AK_GX[bb] * (xf - 1) + AK_GY[bb] * (yf - 1)) * u;
    return x1 * (1 - v) + x2 * v;
  }
  function akFbm(x, y) {
    return (
      akNoise(x, y) * 0.52 +
      akNoise(x * 2.07 + 7.3, y * 2.07 - 4.1) * 0.28 +
      akNoise(x * 4.19 - 11.2, y * 4.19 + 9.4) * 0.14 +
      akNoise(x * 8.3 + 3.1, y * 8.3 - 6.7) * 0.06
    );
  }

  // Sutherland-Hodgman half-plane polygon clipper
  function clipPolyHalf(pts, nx, ny, d, sideSign) {
    const out = [];
    const n = pts.length;
    if (n < 3) return out;
    for (let i = 0; i < n; i++) {
      const a = pts[i];
      const b = pts[(i + 1) % n];
      const da = (nx * a.x + ny * a.y - d) * sideSign;
      const db = (nx * b.x + ny * b.y - d) * sideSign;
      if (da >= 0) out.push(a);
      if ((da >= 0 && db < 0) || (da < 0 && db >= 0)) {
        const t = da / (da - db);
        out.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
      }
    }
    return out;
  }

  function polyStats(pts) {
    let area = 0, cx0 = 0, cy0 = 0;
    const n = pts.length;
    for (let i = 0; i < n; i++) {
      const a = pts[i], b = pts[(i + 1) % n];
      const cr = a.x * b.y - b.x * a.y;
      area += cr;
      cx0 += (a.x + b.x) * cr;
      cy0 += (a.y + b.y) * cr;
    }
    area *= 0.5;
    const absA = Math.abs(area);
    if (absA < 1e-6) return { area: 0, cx: 0, cy: 0 };
    return { area: absA, cx: cx0 / (6 * area), cy: cy0 / (6 * area) };
  }

  function akFaultX(y) {
    return -0.02 + y * 0.068;
  }

  // Recursive BSP Tectonic Fracturing of the Antigravity A Silhouette + Micro-Splinter Cascade
  const AK_PLATES = [];
  {
    const baseA = sampleClosedAgySilhouette(48, 12, 0).map((p) => ({ x: p.x, y: p.y }));
    const faultAngles = [1.50, -0.62, 0.78, -1.08, 1.12, -0.36, 0.44, -0.84];

    let cells = [{ pts: baseA, depth: 0, sideTag: 0 }];
    // Primary vertical-oblique value-inversion fault (Left = translucent frosted crystal, Right = deep twilight obsidian)
    {
      const nx = 0.9977, ny = -0.068, d = -0.02;
      const gap = 0.0095;
      const next = [];
      for (let i = 0; i < cells.length; i++) {
        const L = clipPolyHalf(cells[i].pts, nx, ny, d - gap, -1);
        const R = clipPolyHalf(cells[i].pts, nx, ny, d + gap, 1);
        if (polyStats(L).area > 0.0012) next.push({ pts: L, depth: 1, sideTag: -1 });
        if (polyStats(R).area > 0.0012) next.push({ pts: R, depth: 1, sideTag: 1 });
      }
      cells = next;
    }

    // Recursive fractal BSP cuts: fine surgical fragmentation near the fault core, bold monumental plates along legs
    for (let step = 1; step < faultAngles.length; step++) {
      const ang = faultAngles[step];
      const nx = Math.cos(ang), ny = Math.sin(ang);
      const next = [];
      for (let i = 0; i < cells.length; i++) {
        const cell = cells[i];
        const st = polyStats(cell.pts);
        const nearCore = Math.hypot(st.cx, st.cy + 0.05) < 0.34;
        const minArea = nearCore ? 0.0062 : 0.0155;
        if (st.area < minArea || (step >= 5 && artRand() < 0.45)) {
          next.push(cell);
          continue;
        }
        const dCenter = nx * st.cx + ny * st.cy + (artRand() - 0.5) * 0.05;
        const gap = 0.006 + (step < 3 ? 0.0032 : 0.0014);
        const A = clipPolyHalf(cell.pts, nx, ny, dCenter - gap, -1);
        const B = clipPolyHalf(cell.pts, nx, ny, dCenter + gap, 1);
        const sA = polyStats(A).area, sB = polyStats(B).area;
        if (sA > 0.0010 && sB > 0.0010) {
          next.push({ pts: A, depth: cell.depth + 1, sideTag: cell.sideTag });
          next.push({ pts: B, depth: cell.depth + 1, sideTag: cell.sideTag });
        } else {
          next.push(cell);
        }
      }
      cells = next;
    }

    // Build chiseled crystal slabs with precomputed recessed inset terrace polygons & selective micro-engraving
    let hatchCount = 0;
    for (let i = 0; i < cells.length; i++) {
      const cell = cells[i];
      const st = polyStats(cell.pts);
      const isLit = cell.sideTag < 0 ? (artRand() < 0.88) : (artRand() < 0.14);
      const fLen = Math.hypot(st.cx, st.cy - 0.06) || 1;
      const permShift = st.area < 0.007 ? (0.008 + artRand() * 0.014) : (artRand() * 0.0045);
      const fx = st.cx / fLen + (artRand() - 0.5) * 0.32;
      const fy = (st.cy - 0.06) / fLen + (artRand() - 0.5) * 0.32;
      const pts = cell.pts.map((p) => ({ x: p.x + fx * permShift, y: p.y + fy * permShift }));
      const pcx = st.cx + fx * permShift;
      const pcy = st.cy + fy * permShift;
      // Recessed inset terrace polygon on larger slabs (watchmaking precision detail!)
      const insetPts = st.area > 0.0085
        ? pts.map((p) => ({ x: pcx + (p.x - pcx) * 0.74, y: pcy + (p.y - pcy) * 0.74 }))
        : null;
      const hasHatch = st.area > 0.011 && hatchCount < 4 && (i % 3 === 1);
      if (hasHatch) hatchCount++;

      AK_PLATES.push({
        pts,
        insetPts,
        cx: pcx,
        cy: pcy,
        area: st.area,
        z: (isLit ? 0.028 : 0.010) + (artRand() - 0.5) * 0.04,
        isLit,
        bright: isLit ? (0.14 + artRand() * 0.20) : (0.56 + artRand() * 0.24),
        hasHatch,
        isMicro: false,
        fx,
        fy,
        phase: artRand() * Math.PI * 2,
        amp: 0.0025 + artRand() * 0.0045,
        ox: 0, oy: 0, vx: 0, vy: 0,
      });
    }

    // Secondary medium & micro razor-splinter cascade shearing delicately off the fractured flanks & fault
    for (let i = 0; i < 34; i++) {
      const isMicro = i >= 14;
      const u = -0.96 + (1.92 * ((i * 7) % 34)) / 33 + (artRand() - 0.5) * 0.12;
      const base = agyLocal(u, artRand() < 0.76 ? 1.0 : 0.0);
      const side = u < 0 ? -1 : 1;
      const dist = isMicro
        ? (0.02 + Math.pow(artRand(), 1.2) * 0.32)
        : (0.03 + Math.pow(artRand(), 1.4) * 0.20);
      const thrustAng = side < 0 ? (-1.16 + (artRand() - 0.5) * 0.36) : (1.16 + (artRand() - 0.5) * 0.36);
      const sx = base.x + side * dist * (0.50 + artRand() * 0.75);
      const sy = base.y + (artRand() - 0.5) * dist * 1.35 - 0.02;
      const len = isMicro
        ? (0.012 + Math.pow(artRand(), 1.8) * 0.038)
        : (0.026 + Math.pow(artRand(), 1.6) * 0.082);
      const wid = len * (0.14 + artRand() * 0.20);
      const ca = Math.cos(thrustAng), sa = Math.sin(thrustAng);
      const nx = -sa, ny = ca;
      const pts = [
        { x: sx - ca * len * 0.55, y: sy - sa * len * 0.55 },
        { x: sx + ca * len * 0.10 + nx * wid, y: sy + sa * len * 0.10 + ny * wid },
        { x: sx + ca * len * 0.65, y: sy + sa * len * 0.65 },
        { x: sx - ca * len * 0.12 - nx * wid * 0.48, y: sy - sa * len * 0.12 - ny * wid * 0.48 },
      ];
      const isLit = sx < akFaultX(sy) ? artRand() < 0.76 : artRand() < 0.34;
      AK_PLATES.push({
        pts,
        insetPts: null,
        cx: sx,
        cy: sy,
        area: isMicro ? 0.0005 : 0.0018,
        z: (artRand() - 0.35) * 0.16,
        isLit,
        bright: isLit ? (0.18 + artRand() * 0.26) : (0.52 + artRand() * 0.24),
        hasHatch: false,
        isMicro,
        fx: ca * side + (artRand() - 0.5) * 0.28,
        fy: sa * side - 0.20,
        phase: artRand() * Math.PI * 2,
        amp: isMicro ? (0.006 + artRand() * 0.011) : (0.004 + artRand() * 0.008),
        ox: 0, oy: 0, vx: 0, vy: 0,
      });
    }
  }

  // Ultra-Refined Restrained Twin-Channel 45deg/90deg Architectural Traces (unified theme colors, laser-fine weights!)
  const AK_TRACES = [];
  {
    const specs = [
      // Primary fault spine twin trace (restrained 0.64px pearl-lavender + 0.36px parallel echo)
      { back: false, z: 0.08, w: 0.64, a: 0.50, twin: 0.018, pulse: true, spd: 0.14, ticks: true, pts: [[-0.045, -1.10], [-0.045, -0.66], [-0.008, -0.623], [-0.008, -0.15], [0.020, -0.122], [0.020, 0.44], [-0.028, 0.488], [-0.028, 1.00]] },
      { back: true,  z: -0.04, w: 0.40, a: 0.24, twin: 0,     pulse: true, spd: 0.11, ticks: false, pts: [[0.036, -1.14], [0.036, -0.52], [0.094, -0.462], [0.094, 0.18], [0.046, 0.228], [0.046, 1.06]] },
      // Crown fracture foreground precision trace (clean periwinkle-pearl laser line)
      { back: false, z: 0.10, w: 0.68, a: 0.54, twin: -0.016, pulse: true, spd: 0.17, ticks: false, pts: [[-0.25, -0.63], [-0.115, -0.495], [-0.115, -0.22], [-0.205, -0.13], [-0.205, 0.11]] },
      // Right-flank monolithic vertical-stepped twin channel
      { back: false, z: 0.07, w: 0.56, a: 0.42, twin: 0.016, pulse: true, spd: 0.13, ticks: false, pts: [[0.58, -0.84], [0.58, -0.34], [0.36, -0.12], [0.36, 0.30], [0.49, 0.43], [0.49, 0.90]] },
      { back: true,  z: -0.05, w: 0.38, a: 0.22, twin: 0,     pulse: false, spd: 0, ticks: false, pts: [[0.67, -0.74], [0.67, -0.28], [0.45, -0.06], [0.45, 0.36], [0.57, 0.48], [0.57, 0.80]] },
      // Sweeping diagonal 45deg stepped vector weaving through the twilight mist
      { back: true,  z: -0.03, w: 0.44, a: 0.28, twin: 0,     pulse: true, spd: 0.12, ticks: false, pts: [[-0.76, 0.64], [-0.46, 0.34], [-0.22, 0.34], [0.06, 0.06], [0.28, 0.06], [0.66, -0.32]] },
      { back: false, z: 0.08, w: 0.50, a: 0.38, twin: 0,     pulse: true, spd: 0.16, ticks: false, pts: [[-0.58, 0.56], [-0.34, 0.32], [-0.34, 0.14], [-0.18, -0.02]] },
      // Quiet sakura-lavender deep back-traces echoing the sidebar's lower rose-violet tint
      { back: true,  z: -0.05, w: 0.38, a: 0.24, twin: 0,     pulse: true, spd: 0.10, ticks: false, pts: [[-0.54, -0.62], [-0.54, -0.30], [-0.32, -0.08], [-0.12, -0.08], [0.18, 0.22], [0.18, 0.72]] },
      { back: true,  z: -0.04, w: 0.36, a: 0.22, twin: 0,     pulse: false, spd: 0, ticks: false, pts: [[0.22, -0.70], [0.22, -0.44], [0.40, -0.26], [0.74, -0.26]] },
      // Subtle drafting balance hairlines with 45deg chamfer kicks
      { back: true,  z: -0.06, w: 0.36, a: 0.18, twin: 0,     pulse: false, spd: 0, ticks: false, pts: [[-0.68, -0.74], [-0.68, -0.22], [-0.48, -0.02], [-0.48, 0.48], [-0.64, 0.64]] },
      { back: false, z: 0.09, w: 0.50, a: 0.40, twin: 0,     pulse: false, spd: 0, ticks: false, pts: [[0.14, 0.42], [0.24, 0.52], [0.46, 0.52], [0.58, 0.64]] },
      { back: true,  z: -0.06, w: 0.35, a: 0.17, twin: 0,     pulse: false, spd: 0, ticks: false, pts: [[-0.78, -0.42], [-0.36, -0.42], [-0.28, -0.50]] },
      { back: true,  z: -0.06, w: 0.35, a: 0.17, twin: 0,     pulse: false, spd: 0, ticks: false, pts: [[0.18, 0.74], [0.44, 0.74], [0.56, 0.62]] },
    ];
    for (let i = 0; i < specs.length; i++) {
      const sp = specs[i];
      const segLens = [0];
      let total = 0;
      for (let k = 1; k < sp.pts.length; k++) {
        total += Math.hypot(sp.pts[k][0] - sp.pts[k - 1][0], sp.pts[k][1] - sp.pts[k - 1][1]);
        segLens.push(total);
      }
      AK_TRACES.push({
        back: sp.back, z: sp.z, w: sp.w, a: sp.a, twin: sp.twin,
        pulse: sp.pulse, spd: sp.spd, ticks: sp.ticks, phase: artRand(),
        pts: sp.pts, segLens, total: total || 1,
      });
    }
  }

  // Deep-field out-of-focus background crystal shards (optically blurred into the theme-unified twilight mist)
  const AK_BG_SHARDS = [];
  for (let i = 0; i < 16; i++) {
    const ang = artRand() * Math.PI * 2;
    const rad = 0.16 + artRand() * 0.72;
    const cx0 = Math.cos(ang) * rad * 0.80;
    const cy0 = Math.sin(ang) * rad * 1.06;
    const len = 0.08 + artRand() * 0.20;
    const wid = len * (0.26 + artRand() * 0.32);
    const rot = (artRand() - 0.5) * Math.PI;
    const ca = Math.cos(rot), sa = Math.sin(rot);
    AK_BG_SHARDS.push({
      pts: [
        [cx0 - ca * len * 0.5, cy0 - sa * len * 0.5],
        [cx0 + ca * len * 0.1 - sa * wid, cy0 + sa * len * 0.1 + ca * wid],
        [cx0 + ca * len * 0.6, cy0 + sa * len * 0.6],
        [cx0 - ca * len * 0.15 + sa * wid * 0.6, cy0 - sa * len * 0.15 - ca * wid * 0.6],
      ],
      cy: cy0,
      a: 0.07 + artRand() * 0.09,
    });
  }

  // Fine upward-drifting atmospheric stardust motes (restrained, theme-unified periwinkle -> sakura)
  const AK_DUST = [];
  for (let i = 0; i < 64; i++) {
    AK_DUST.push({
      x: (artRand() * 2 - 1) * 0.84,
      y: (artRand() * 2 - 1) * 1.15,
      z: (artRand() - 0.4) * 0.24,
      vy: -(0.012 + artRand() * 0.028),
      vx: (artRand() - 0.5) * 0.006,
      r: 0.40 + Math.pow(artRand(), 2.4) * 1.35,
      tw: artRand() * Math.PI * 2,
    });
  }

  // Pre-baked domain-warped twilight-periwinkle -> dusty-sakura mineral mist + soft DOF shards
  let akMistCanvas = null;
  let akMistKey = "";
  function buildAkMist(W, H, S, dpr) {
    const MW = Math.max(64, Math.round(W * 0.75));
    const MH = Math.max(64, Math.round(H * 0.75));
    if (!akMistCanvas) akMistCanvas = document.createElement("canvas");
    akMistCanvas.width = MW;
    akMistCanvas.height = MH;
    const mc = akMistCanvas.getContext("2d");
    const img = mc.createImageData(MW, MH);
    const d = img.data;
    const cxm = MW * 0.5, cym = MH * 0.5, sm = S * 0.75;

    for (let y = 0; y < MH; y++) {
      const ly = (y - cym) / sm;
      const baseCol = akThemeCol(ly, 0);
      for (let x = 0; x < MW; x++) {
        const lx = (x - cxm) / sm;
        const dA = Math.hypot(lx * 1.10, (ly + 0.03) * 0.78);
        const env = Math.exp(-dA * dA * 1.85);
        if (env < 0.025) continue;
        const wx = akFbm(lx * 2.15 + 3.4, ly * 2.15 - 1.8);
        const wy = akFbm(lx * 2.15 - 5.2, ly * 2.15 + 6.1);
        const n = akFbm(lx * 2.4 + wx * 1.2, ly * 2.4 + wy * 1.2);
        const cloud = Math.max(0, Math.min(1, (n + 0.32) * 1.40));
        const density = Math.pow(cloud, 2.3) * env;
        if (density < 0.015) continue;

        const faultGlow = Math.exp(-Math.pow((lx - akFaultX(ly)) / 0.26, 2));
        const col = lerpRgb(AK_SLATE, baseCol, 0.35 + faultGlow * 0.55);
        const o = (y * MW + x) * 4;
        d[o] = col[0];
        d[o + 1] = col[1];
        d[o + 2] = col[2];
        d[o + 3] = Math.round(Math.min(0.28, density * 0.40) * 255);
      }
    }
    mc.putImageData(img, 0, 0);

    mc.save();
    mc.filter = "blur(4px)";
    for (let i = 0; i < AK_BG_SHARDS.length; i++) {
      const sh = AK_BG_SHARDS[i];
      mc.fillStyle = rgbaStr(akThemeCol(sh.cy, 0.1), sh.a);
      mc.beginPath();
      for (let k = 0; k < sh.pts.length; k++) {
        const px = cxm + sh.pts[k][0] * sm;
        const py = cym + sh.pts[k][1] * sm;
        if (k === 0) mc.moveTo(px, py);
        else mc.lineTo(px, py);
      }
      mc.closePath();
      mc.fill();
    }
    mc.restore();
    void dpr;
  }

  let artParX = 0;
  let artParY = 0;
  let artFracturePos = 0;
  let artFractureVel = 0;
  let artLastClickRef = null;

  function syncSidebarArtBounds() {
    if (!artWrap || !artCanvas || !artCtx) return;
    const sb = document.querySelector('[role="navigation"][aria-label="Sidebar"]');
    if (!sb || !document.body.contains(sb)) return;
    const sbRect = sb.getBoundingClientRect();
    if (sbRect.width < 120 || sbRect.height < 260) return;

    const nonArtChildren = Array.from(sb.children).filter((el) => el.id !== SIDEBAR_ART_ID);
    const scrollBox = sb.querySelector(".overflow-y-auto") || nonArtChildren[3];
    const scrollRect = scrollBox ? scrollBox.getBoundingClientRect() : null;
    let lastItemBottom = 0;
    if (scrollBox && scrollRect) {
      const items = scrollBox.querySelectorAll("button, a");
      for (let i = 0; i < items.length; i++) {
        const r = items[i].getBoundingClientRect();
        if (r.height > 0 && r.bottom > lastItemBottom) {
          lastItemBottom = Math.min(r.bottom, scrollRect.bottom);
        }
      }
    }

    const ctrlEl = document.getElementById(SIDEBAR_CTRL_ID);
    const footerEl =
      (ctrlEl ? ctrlEl.parentElement : null) ||
      nonArtChildren[nonArtChildren.length - 1] ||
      nonArtChildren[4];
    const footerTop = footerEl ? footerEl.getBoundingClientRect().top - sbRect.top : sbRect.height - 90;

    const rawOpenTop = lastItemBottom > 0 ? lastItemBottom - sbRect.top + 6 : Math.round(sbRect.height * 0.46);
    const rawSpan = footerTop - 4 - rawOpenTop;

    let bandTop, bandH, targetOpacity;
    if (rawSpan >= 230) {
      bandTop = Math.round(rawOpenTop);
      bandH = Math.round(rawSpan);
      targetOpacity = "1";
    } else {
      bandH = Math.min(300, Math.max(200, Math.round(footerTop - 165)));
      bandTop = Math.round(footerTop - 4 - bandH);
      targetOpacity = rawSpan < 120 ? "0.14" : "0.32";
    }

    const nextTopPx = bandTop + "px";
    const nextHPx = bandH + "px";
    if (artWrap.style.top !== nextTopPx) artWrap.style.top = nextTopPx;
    if (artWrap.style.height !== nextHPx) artWrap.style.height = nextHPx;
    if (artWrap.style.opacity !== targetOpacity) artWrap.style.opacity = targetOpacity;

    const dpr = Math.min(2.5, window.devicePixelRatio || 2);
    const wInt = Math.round(sbRect.width);
    const hInt = Math.round(bandH);
    const targetCW = Math.round(wInt * dpr);
    const targetCH = Math.round(hInt * dpr);
    if (artW !== wInt || artH !== hInt || artDpr !== dpr || artCanvas.width !== targetCW || artCanvas.height !== targetCH) {
      artW = wInt;
      artH = hInt;
      artDpr = dpr;
      artCanvas.width = targetCW;
      artCanvas.height = targetCH;
      artCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
  }

  function ensureSidebarArtMounted() {
    if (!BG_ENABLED) return;
    const sb = document.querySelector('[role="navigation"][aria-label="Sidebar"]');
    if (!sb) return;
    let existing = document.getElementById(SIDEBAR_ART_ID);
    if (!existing || !sb.contains(existing)) {
      if (existing) existing.remove();
      artWrap = document.createElement("div");
      artWrap.id = SIDEBAR_ART_ID;
      artCanvas = document.createElement("canvas");
      artWrap.appendChild(artCanvas);
      sb.insertBefore(artWrap, sb.firstChild);
      artCtx = artCanvas.getContext("2d", { alpha: true });
    } else {
      artWrap = existing;
      artCanvas = existing.querySelector("canvas");
      if (artCanvas && !artCtx) artCtx = artCanvas.getContext("2d", { alpha: true });
    }
    syncSidebarArtBounds();
    if (!document.hidden && !artRaf) {
      artLastTs = 0;
      artRaf = requestAnimationFrame(renderSidebarArtFrame);
    }
  }

  function renderSidebarArtFrame(now) {
    if (!BG_ENABLED) return;
    if (document.hidden) {
      artRaf = 0;
      return;
    }
    artRaf = requestAnimationFrame(renderSidebarArtFrame);
    if (!artCtx || !artCanvas || artW < 80 || artH < 120) return;
    // ~45fps cap keeps it calm and light on CPU
    if (artLastTs && now - artLastTs < 20) return;

    const dt = artLastTs ? Math.min(0.06, (now - artLastTs) / 1000) : 0.016;
    artLastTs = now;
    const t = now / 1000;
    artSpinBoost *= Math.exp(-dt * 1.9);
    const bloom = Math.min(1, artSpinBoost / 1.6);

    const W = artW;
    const H = artH;
    const cx = W * 0.5;
    const cy = H * 0.5;
    const S = Math.min(W * 0.65, H * 0.45);

    const pointerInside = artMouseActive && artMouseX >= 0 && artMouseX <= W && artMouseY >= 0 && artMouseY <= H;
    const damp = 1 - Math.exp(-dt * 5.0);
    artParX += ((pointerInside ? (artMouseX - cx) / (W * 0.5) : 0) - artParX) * damp;
    artParY += ((pointerInside ? (artMouseY - cy) / (H * 0.5) : 0) - artParY) * damp;
    artHoverGlow += ((pointerInside ? 1 : 0) - artHoverGlow) * damp;

    // Smooth critically-damped tectonic fracture separation on hover/click
    const targetFrac = artHoverGlow * 0.34 + bloom * 1.20;
    const ff = (targetFrac - artFracturePos) * 30 - artFractureVel * 8.8;
    artFractureVel += ff * dt;
    artFracturePos += artFractureVel * dt;

    const hov = artHoverGlow;
    const gl = 1 + hov * 0.24 + bloom * 0.40;

    function pXY(lx, ly, z) {
      const zs = (z || 0) * (1 + artFracturePos * 0.35);
      return {
        x: cx + lx * S + artParX * (zs * 102),
        y: cy + ly * S + artParY * (zs * 76),
      };
    }

    const c = artCtx;
    c.clearRect(0, 0, W, H);
    c.lineCap = "butt";
    c.lineJoin = "miter";

    // Helper: draw laser-fine twin-channel 45deg/90deg architectural traces with unified theme gradient
    function drawTraces(isBack) {
      for (let i = 0; i < AK_TRACES.length; i++) {
        const T = AK_TRACES[i];
        if (T.back !== isBack) continue;
        const scr = [];
        for (let k = 0; k < T.pts.length; k++) {
          scr.push(pXY(T.pts[k][0], T.pts[k][1], T.z));
        }
        const pStart = scr[0], pEnd = scr[scr.length - 1];
        const colA = akThemeCol(T.pts[0][1], isBack ? 0.12 : 0.42);
        const colB = akThemeCol(T.pts[T.pts.length - 1][1], isBack ? 0.12 : 0.42);
        const g = c.createLinearGradient(pStart.x, pStart.y, pEnd.x, pEnd.y);
        g.addColorStop(0, rgbaStr(colA, 0));
        g.addColorStop(0.16, rgbaStr(colA, T.a * gl));
        g.addColorStop(0.84, rgbaStr(colB, T.a * gl));
        g.addColorStop(1, rgbaStr(colB, 0));
        c.strokeStyle = g;
        c.lineWidth = T.w;
        c.beginPath();
        for (let k = 0; k < scr.length; k++) {
          if (k === 0) c.moveTo(scr[k].x, scr[k].y);
          else c.lineTo(scr[k].x, scr[k].y);
        }
        c.stroke();

        // Ultra-fine parallel twin rail (0.35px architectural double-channel precision)
        if (T.twin) {
          const ox = T.twin * S;
          const gt = c.createLinearGradient(pStart.x + ox, pStart.y, pEnd.x + ox, pEnd.y);
          gt.addColorStop(0, rgbaStr(colA, 0));
          gt.addColorStop(0.22, rgbaStr(colA, T.a * 0.42 * gl));
          gt.addColorStop(0.78, rgbaStr(colB, T.a * 0.42 * gl));
          gt.addColorStop(1, rgbaStr(colB, 0));
          c.strokeStyle = gt;
          c.lineWidth = 0.35;
          c.beginPath();
          for (let k = 0; k < scr.length; k++) {
            if (k === 0) c.moveTo(scr[k].x + ox, scr[k].y);
            else c.lineTo(scr[k].x + ox, scr[k].y);
          }
          c.stroke();
        }

        // Microscopic watchmaking calibration hash-ticks along a short span of the main fault spine
        if (T.ticks && scr.length >= 6) {
          c.strokeStyle = rgbaStr(AK_PEARL, 0.24 * gl);
          c.lineWidth = 0.38;
          c.beginPath();
          const a = scr[4], b = scr[5];
          for (let tk = 1; tk <= 7; tk++) {
            const ty = a.y + ((b.y - a.y) * tk) / 8;
            const tl = tk === 4 ? 4.2 : 2.0;
            c.moveTo(a.x + 2, ty);
            c.lineTo(a.x + 2 + tl, ty);
          }
          c.stroke();
        }

        // Tiny crisp hollow micro-diamond accent at one internal 45deg bend
        if (!isBack && T.w >= 0.55 && scr.length >= 4) {
          const jPt = scr[2];
          c.strokeStyle = rgbaStr(akThemeCol(T.pts[2][1], 0.55), 0.52 * gl);
          c.lineWidth = 0.45;
          c.beginPath();
          c.moveTo(jPt.x, jPt.y - 2.0); c.lineTo(jPt.x + 2.0, jPt.y);
          c.lineTo(jPt.x, jPt.y + 2.0); c.lineTo(jPt.x - 2.0, jPt.y);
          c.closePath();
          c.stroke();
        }

        // Serene, restrained luminous signal gliding along the 45deg/90deg channel
        if (T.pulse) {
          const ph = (t * T.spd * (1 + artSpinBoost * 0.65) + T.phase) % 1;
          const dist0 = Math.max(0, ph * T.total - 0.14);
          const dist1 = Math.min(T.total, ph * T.total + 0.03);
          if (dist1 > dist0) {
            const fade = Math.sin(ph * Math.PI);
            c.strokeStyle = rgbaStr(AK_PEARL, Math.min(0.88, (0.50 + bloom * 0.32) * fade));
            c.lineWidth = T.w + 0.35;
            c.beginPath();
            let started = false;
            for (let k = 1; k < T.pts.length; k++) {
              const s0 = T.segLens[k - 1], s1 = T.segLens[k];
              if (s1 < dist0 || s0 > dist1) continue;
              const segL = Math.max(1e-4, s1 - s0);
              const f0 = Math.max(0, (dist0 - s0) / segL);
              const f1 = Math.min(1, (dist1 - s0) / segL);
              const ax = scr[k - 1].x + (scr[k].x - scr[k - 1].x) * f0;
              const ay = scr[k - 1].y + (scr[k].y - scr[k - 1].y) * f0;
              const bx = scr[k - 1].x + (scr[k].x - scr[k - 1].x) * f1;
              const by = scr[k - 1].y + (scr[k].y - scr[k - 1].y) * f1;
              if (!started) { c.moveTo(ax, ay); started = true; }
              else c.lineTo(ax, ay);
              c.lineTo(bx, by);
            }
            c.stroke();
          }
        }
      }
    }

    // 1. Back-layer 45deg/90deg architectural traces (softly veiled behind the twilight mist)
    drawTraces(true);

    // 2. Pre-baked Theme-Unified Twilight Mineral Mist + Out-of-Focus Deep-Field Crystal Shards
    {
      const key = W + "x" + H + "@" + Math.round(S);
      if (akMistKey !== key) {
        buildAkMist(W, H, S, artDpr);
        akMistKey = key;
      }
      if (akMistCanvas) {
        c.save();
        const mx = -artParX * 7 + Math.sin(t * 0.24) * 2.5;
        const my = -artParY * 5 + Math.cos(t * 0.19) * 2.0;
        c.globalAlpha = Math.min(0.95, 0.80 + 0.06 * Math.sin(t * 0.42) + bloom * 0.12);
        c.drawImage(akMistCanvas, mx - 8, my - 8, W + 16, H + 16);
        c.restore();
      }
    }

    // 3. Restrained Theme-Unified Periwinkle-Lavender Seam Glow Behind the Tectonic Fault
    {
      const pCore = pXY(-0.02, -0.04, -0.02);
      const rg = c.createRadialGradient(pCore.x, pCore.y, 0, pCore.x, pCore.y, 0.58 * S);
      rg.addColorStop(0, rgbaStr(AK_LAV, 0.13 + artFracturePos * 0.07 + bloom * 0.10));
      rg.addColorStop(0.50, rgbaStr(AK_PERI, 0.045));
      rg.addColorStop(1, rgbaStr(AK_PERI, 0));
      c.fillStyle = rg;
      c.fillRect(0, 0, W, H);
    }

    // 4. Hero Antigravity A — Recursive BSP Chiseled Crystal Slabs & Micro-Splinter Cascade
    //    (Directional key-lit specular bevels + recessed inset terraces + selective 45deg micro-engraving)
    {
      const newestWave = artWaves.length ? artWaves[artWaves.length - 1] : null;
      let clickX = null, clickY = null;
      if (newestWave && newestWave !== artLastClickRef) {
        artLastClickRef = newestWave;
        clickX = newestWave.x;
        clickY = newestWave.y;
      }

      const kSpring = 22, kDamp = 6.2;
      for (let i = 0; i < AK_PLATES.length; i++) {
        const P = AK_PLATES[i];
        const levY = Math.sin(t * 0.48 + P.phase) * P.amp;
        const levX = Math.cos(t * 0.36 + P.phase) * P.amp * 0.55;
        const sep = artFracturePos * 0.040;
        const pc = pXY(P.cx + levX + P.fx * sep, P.cy + levY + P.fy * sep, P.z);

        let fx = -kSpring * P.ox - kDamp * P.vx;
        let fy = -kSpring * P.oy - kDamp * P.vy;
        let pGlow = 0;
        if (pointerInside) {
          const dx = pc.x + P.ox - artMouseX;
          const dy = pc.y + P.oy - artMouseY;
          const d2 = dx * dx + dy * dy;
          if (d2 < 5625 && d2 > 0.01) {
            const d = Math.sqrt(d2), inf = 1 - d / 75;
            fx += (dx / d) * 300 * inf * inf;
            fy += (dy / d) * 300 * inf * inf;
            pGlow = inf;
          }
        }
        if (clickX !== null) {
          const dx = pc.x + P.ox - clickX;
          const dy = pc.y + P.oy - clickY;
          const d = Math.sqrt(dx * dx + dy * dy) + 12;
          const imp = Math.min(170, 5000 / (d + 25));
          P.vx += (dx / d) * imp;
          P.vy += (dy / d) * imp;
        }
        P.vx += fx * dt; P.vy += fy * dt;
        P.ox += P.vx * dt; P.oy += P.vy * dt;

        const baseOffX = (levX + P.fx * sep) * S + P.ox;
        const baseOffY = (levY + P.fy * sep) * S + P.oy;
        const p0Ref = pXY(0, 0, P.z);

        const sPts = [];
        let minY = 1e9, maxY = -1e9, minX = 1e9, maxX = -1e9;
        c.beginPath();
        for (let k = 0; k < P.pts.length; k++) {
          const sx = p0Ref.x + P.pts[k].x * S + baseOffX;
          const sy = p0Ref.y + P.pts[k].y * S + baseOffY;
          sPts.push(sx, sy);
          if (sx < minX) minX = sx; if (sx > maxX) maxX = sx;
          if (sy < minY) minY = sy; if (sy > maxY) maxY = sy;
          if (k === 0) c.moveTo(sx, sy);
          else c.lineTo(sx, sy);
        }
        c.closePath();

        const tCol = akThemeCol(P.cy, 0);
        const hiCol = akThemeCol(P.cy, 0.58);

        if (P.isLit) {
          // Chiseled translucent frosted periwinkle-lavender-sakura quartz facet
          const g = c.createLinearGradient(minX, minY, maxX, maxY);
          g.addColorStop(0, rgbaStr(hiCol, Math.min(0.68, (P.bright * 1.35 + pGlow * 0.24 + bloom * 0.14) * gl)));
          g.addColorStop(0.58, rgbaStr(tCol, (P.bright * 0.68 + pGlow * 0.14) * gl));
          g.addColorStop(1, rgbaStr(AK_SLATE, P.bright * 0.24));
          c.fillStyle = g;
          c.fill();
        } else {
          // Deep twilight violet-obsidian shadow slab (unified with sidebar glass)
          const g = c.createLinearGradient(minX, minY, maxX, maxY);
          g.addColorStop(0, rgbaStr(AK_OBS_A, P.bright));
          g.addColorStop(1, rgbaStr(AK_OBS_B, Math.min(0.90, P.bright + 0.18)));
          c.fillStyle = g;
          c.fill();
        }

        // Selective clipped 45deg micro-engraved hatching inside 3-4 larger slabs (restrained gallery texture!)
        if (P.hasHatch) {
          c.save();
          c.clip();
          c.strokeStyle = rgbaStr(hiCol, (P.isLit ? 0.14 : 0.11) * gl);
          c.lineWidth = 0.35;
          c.beginPath();
          const span = Math.max(maxX - minX, maxY - minY) + 12;
          for (let d = -span; d <= span; d += 3.0) {
            c.moveTo(minX + d, maxY + 4);
            c.lineTo(minX + d + span, maxY + 4 - span);
          }
          c.stroke();
          c.restore();
        }

        // Whisper-thin full base rim (never thick cartoon outlines!)
        c.beginPath();
        for (let k = 0; k < sPts.length; k += 2) {
          if (k === 0) c.moveTo(sPts[k], sPts[k + 1]);
          else c.lineTo(sPts[k], sPts[k + 1]);
        }
        c.closePath();
        c.lineWidth = P.isMicro ? 0.35 : 0.42;
        c.strokeStyle = rgbaStr(tCol, (P.isLit ? 0.28 : 0.24) * gl + pGlow * 0.30);
        c.stroke();

        // Directional top-left key-lit specular bevel highlight ONLY on lit crystal edges (real cut-quartz feel!)
        if (!P.isMicro) {
          const nPts = P.pts.length;
          c.lineWidth = 0.68;
          c.strokeStyle = rgbaStr(AK_PEARL, Math.min(0.90, ((P.isLit ? 0.56 : 0.38) + pGlow * 0.38 + bloom * 0.20) * gl));
          c.beginPath();
          for (let k = 0; k < nPts; k++) {
            const x1 = sPts[k * 2], y1 = sPts[k * 2 + 1];
            const nk = (k + 1) % nPts;
            const x2 = sPts[nk * 2], y2 = sPts[nk * 2 + 1];
            const ex = x2 - x1, ey = y2 - y1;
            const el = Math.hypot(ex, ey) || 1;
            // Outward normal for CW polygon in screen coords: (ey/el, -ex/el)
            const nx = ey / el, ny = -ex / el;
            // Key light from upper-left (-0.55, -0.84)
            if (nx * -0.55 + ny * -0.84 > 0.22) {
              c.moveTo(x1, y1);
              c.lineTo(x2, y2);
            }
          }
          c.stroke();
        }

        // Recessed inset terrace hairline frame on larger sculptural slabs (exquisite architectural micro-detail!)
        if (P.insetPts) {
          c.lineWidth = 0.36;
          c.strokeStyle = rgbaStr(hiCol, (P.isLit ? 0.20 : 0.16) * gl + pGlow * 0.22);
          c.beginPath();
          for (let k = 0; k < P.insetPts.length; k++) {
            const ix = p0Ref.x + P.insetPts[k].x * S + baseOffX;
            const iy = p0Ref.y + P.insetPts[k].y * S + baseOffY;
            if (k === 0) c.moveTo(ix, iy);
            else c.lineTo(ix, iy);
          }
          c.closePath();
          c.stroke();
        }
      }
    }

    // 5. Foreground Laser-Fine Stepped 45deg/90deg Architectural Traces
    drawTraces(false);

    // 6. Restrained Upward-Drifting Atmospheric Stardust (theme-unified periwinkle -> sakura)
    c.save();
    c.globalCompositeOperation = "lighter";
    {
      for (let i = 0; i < AK_DUST.length; i++) {
        const m = AK_DUST[i];
        m.y += m.vy * dt * (1 + artSpinBoost * 0.7);
        m.x += m.vx * dt;
        if (m.y < -1.18) { m.y = 1.18; m.x = (artRand() * 2 - 1) * 0.82; }
        const p = pXY(m.x, m.y, m.z);
        const tw = 0.45 + 0.55 * Math.sin(t * 1.2 + m.tw);
        const edgeFade = Math.sin(Math.max(0, Math.min(1, (m.y + 1.18) / 2.36)) * Math.PI);
        const a = (0.24 + bloom * 0.18) * tw * edgeFade;
        c.fillStyle = rgbaStr(akThemeCol(m.y, 0.45), a);
        c.fillRect(p.x - m.r * 0.5, p.y - m.r * 0.5, m.r, m.r);
      }
    }

    // 7. Restrained Click Feedback: Razor Pearl-Lavender Tectonic Fault Flash
    for (let i = artWaves.length - 1; i >= 0; i--) {
      const wv = artWaves[i];
      wv.r += wv.vr * dt * 1.15;
      wv.alpha -= dt * 1.45;
      if (wv.alpha <= 0) { artWaves.splice(i, 1); continue; }
      if (wv.col !== COL_SAPPHIRE) continue;
      const len = wv.r * 0.88;
      const g = c.createLinearGradient(wv.x - len * 0.6, wv.y + len * 0.8, wv.x + len * 0.6, wv.y - len * 0.8);
      g.addColorStop(0, rgbaStr(AK_PEARL, 0));
      g.addColorStop(0.5, rgbaStr(AK_PEARL, wv.alpha * 0.45));
      g.addColorStop(1, rgbaStr(AK_PEARL, 0));
      c.strokeStyle = g;
      c.lineWidth = 0.65;
      c.beginPath();
      c.moveTo(wv.x - len * 0.6, wv.y + len * 0.8);
      c.lineTo(wv.x + len * 0.6, wv.y - len * 0.8);
      c.stroke();
    }
    if (artBursts.length) artBursts.length = 0;
    c.restore();
  }

  const onArtPointerMove = (ev) => {
    if (!artCanvas) return;
    const rect = artCanvas.getBoundingClientRect();
    const nx = ev.clientX - rect.left;
    const ny = ev.clientY - rect.top;
    if (artMouseActive) {
      artMouseVx = Math.max(-60, Math.min(60, nx - artMouseX));
      artMouseVy = Math.max(-60, Math.min(60, ny - artMouseY));
    }
    artMouseX = nx;
    artMouseY = ny;
    artMouseActive = true;
  };
  const onArtPointerLeave = () => {
    artMouseActive = false;
  };
  const onArtPointerDown = (ev) => {
    if (!artCanvas || !artWrap) return;
    if (ev.target && ev.target.closest && ev.target.closest("button, a, input, [role='button']")) return;
    const rect = artCanvas.getBoundingClientRect();
    if (ev.clientX < rect.left || ev.clientX > rect.right || ev.clientY < rect.top || ev.clientY > rect.bottom) return;
    const lx = ev.clientX - rect.left;
    const ly = ev.clientY - rect.top;
    artSpinBoost = Math.min(4.5, artSpinBoost + 1.6);
    artWaves.push({ x: lx, y: ly, r: 6, vr: 145, alpha: 0.9, col: COL_SAPPHIRE });
    artWaves.push({ x: lx, y: ly, r: 2, vr: 95, alpha: 0.75, col: COL_AMBER });
    const palette = [COL_EMERALD, COL_SAPPHIRE, COL_AMBER, COL_CORAL, COL_SAKURA];
    for (let k = 0; k < 12; k++) {
      const ang = (k / 12) * Math.PI * 2 + (artRand() - 0.5) * 0.25;
      const spd = 40 + artRand() * 70;
      artBursts.push({
        x: lx,
        y: ly,
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd,
        r: 1.0 + artRand() * 1.4,
        alpha: 0.95,
        col: palette[k % palette.length],
      });
    }
  };
  const onArtVisibility = () => {
    if (!document.hidden && BG_ENABLED && !artRaf) {
      artLastTs = 0;
      artRaf = requestAnimationFrame(renderSidebarArtFrame);
    }
  };

  if (BG_ENABLED) {
    window.addEventListener("pointermove", onArtPointerMove, { passive: true });
    window.addEventListener("pointerleave", onArtPointerLeave, { passive: true });
    window.addEventListener("pointerdown", onArtPointerDown, true);
    document.addEventListener("visibilitychange", onArtVisibility);
    ensureSidebarArtMounted();
    if (!document.hidden) artRaf = requestAnimationFrame(renderSidebarArtFrame);
  }

  // --- Antigravity Sidebar Pet Toggle (above Settings) ---
  let sidebarVisible = ${currentPrefs.petVisible ? "true" : "false"};
  let sidebarBgEnabled = BG_ENABLED;
  let sidebarBgPending = false;

  function paintSidebarSwitch(track, knob, on) {
    if (!track || !knob) return;
    track.style.background = on
      ? "linear-gradient(90deg, rgba(114, 158, 255, 0.56), rgba(176, 148, 244, 0.52) 55%, rgba(238, 156, 210, 0.58))"
      : "rgba(196, 210, 255, 0.11)";
    track.style.boxShadow = on
      ? "inset 0 0 0 1px rgba(214, 228, 255, 0.28)"
      : "inset 0 0 0 1px rgba(196, 210, 255, 0.14)";
    knob.style.transform = on ? "translateX(10px)" : "translateX(0px)";
    knob.style.background = on ? "#f6f8ff" : "rgba(220, 228, 255, 0.52)";
  }

  function renderSidebarState(row) {
    if (!row) return;
    paintSidebarSwitch(row.querySelector("[data-gh-sw-track]"), row.querySelector("[data-gh-sw-knob]"), sidebarVisible);
    paintSidebarSwitch(row.querySelector("[data-gh-wp-track]"), row.querySelector("[data-gh-wp-knob]"), sidebarBgEnabled);
  }

  function ensureSidebarControl() {
    let existing = document.getElementById(SIDEBAR_CTRL_ID);
    if (existing && document.body.contains(existing)) {
      renderSidebarState(existing);
      return;
    }
    const sidebarNav = document.querySelector('[role="navigation"][aria-label="Sidebar"]');
    const candidates = Array.from((sidebarNav || document).querySelectorAll("button, a"));
    const settingsBtn = candidates.find((el) => /^(Settings|设置|設定|설정)$/i.test((el.textContent || "").trim()));
    if (!settingsBtn || !settingsBtn.parentElement) return;

    const row = document.createElement("div");
    row.id = SIDEBAR_CTRL_ID;
    row.style.cssText =
      "display:flex;align-items:center;gap:2px;width:100%;box-sizing:border-box;padding-top:6px;margin-top:4px;";

    const toggleBtn = document.createElement("button");
    toggleBtn.type = "button";
    toggleBtn.title = "显示 / 隐藏 哈基米桌宠";
    toggleBtn.style.cssText =
      "flex:1;height:30px;display:flex;align-items:center;justify-content:space-between;gap:8px;padding:0 8px;border-radius:6px;border:none;background:transparent;color:rgba(238,242,255,0.80);font-size:13px;font-weight:400;cursor:pointer;transition:background 0.14s ease,color 0.14s ease;";
    toggleBtn.innerHTML =
      '<span style="display:flex;align-items:center;gap:8px;white-space:nowrap;">' +
      '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" style="flex:none;"><rect x="3.5" y="3.5" width="9" height="9" transform="rotate(45 8 8)" stroke="rgba(164,202,255,0.72)" stroke-width="1"/><circle cx="8" cy="8" r="1.4" fill="rgba(238,218,172,0.88)"/><path d="M8 1V3.2M8 12.8V15M1 8H3.2M12.8 8H15" stroke="rgba(242,166,216,0.58)" stroke-width="0.9"/></svg>' +
      '<span>哈基米</span></span>' +
      '<span data-gh-sw-track style="width:24px;height:14px;border-radius:999px;padding:2px;box-sizing:border-box;display:inline-flex;align-items:center;transition:background 0.16s ease,box-shadow 0.16s ease;">' +
      '<span data-gh-sw-knob style="width:10px;height:10px;border-radius:999px;transition:transform 0.16s ease,background 0.16s ease;"></span></span>';
    toggleBtn.addEventListener("mouseenter", () => {
      toggleBtn.style.background = "rgba(255, 255, 255, 0.06)";
      toggleBtn.style.color = "#ffffff";
    });
    toggleBtn.addEventListener("mouseleave", () => {
      toggleBtn.style.background = "transparent";
      toggleBtn.style.color = "rgba(243,244,246,0.78)";
    });
    toggleBtn.addEventListener("click", () => {
      fetch("http://127.0.0.1:${PORT}/api/pet-toggle", { method: "POST" })
        .then((r) => r.json())
        .then((d) => {
          if (typeof d?.visible === "boolean") {
            sidebarVisible = d.visible;
            renderSidebarState(row);
          }
        })
        .catch(() => {});
    });

    const wpBtn = document.createElement("button");
    wpBtn.type = "button";
    wpBtn.dataset.ghRole = "wallpaper";
    wpBtn.title = "切换 主题壁纸 / 原版界面";
    wpBtn.style.cssText =
      "flex:1 1 100%;height:30px;display:flex;align-items:center;justify-content:space-between;gap:8px;padding:0 8px;border-radius:6px;border:none;background:transparent;color:rgba(238,242,255,0.80);font-size:13px;font-weight:400;cursor:pointer;transition:background 0.14s ease,color 0.14s ease;";
    wpBtn.innerHTML =
      '<span style="display:flex;align-items:center;gap:8px;white-space:nowrap;">' +
      '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="rgba(164,202,255,0.78)" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" style="flex:none;"><rect x="3" y="4" width="18" height="16" rx="2.5"/><circle cx="8.5" cy="9.5" r="1.6" fill="rgba(238,218,172,0.88)" stroke="none"/><path d="M21 16l-5.2-5.2L6 20" stroke="rgba(242,166,216,0.72)"/></svg>' +
      '<span data-gh-wp-label>壁纸</span></span>' +
      '<span data-gh-wp-track style="width:24px;height:14px;border-radius:999px;padding:2px;box-sizing:border-box;display:inline-flex;align-items:center;transition:background 0.16s ease,box-shadow 0.16s ease;">' +
      '<span data-gh-wp-knob style="width:10px;height:10px;border-radius:999px;transition:transform 0.16s ease,background 0.16s ease;"></span></span>';
    wpBtn.addEventListener("mouseenter", () => {
      wpBtn.style.background = "rgba(255, 255, 255, 0.06)";
      wpBtn.style.color = "#ffffff";
    });
    wpBtn.addEventListener("mouseleave", () => {
      wpBtn.style.background = "transparent";
      wpBtn.style.color = "rgba(243,244,246,0.78)";
    });
    wpBtn.addEventListener("click", () => {
      if (sidebarBgPending) return;
      const prev = sidebarBgEnabled;
      sidebarBgEnabled = !prev;
      sidebarBgPending = true;
      renderSidebarState(row);
      fetch("http://127.0.0.1:${PORT}/api/wallpaper", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ bgEnabled: sidebarBgEnabled }),
      })
        .then((r) => r.json())
        .then((d) => {
          if (typeof d?.bgEnabled === "boolean") sidebarBgEnabled = d.bgEnabled;
        })
        .catch(() => {
          sidebarBgEnabled = prev;
        })
        .finally(() => {
          sidebarBgPending = false;
          renderSidebarState(document.getElementById(SIDEBAR_CTRL_ID));
        });
    });

    const dimBtn = document.createElement("button");
    dimBtn.type = "button";
    dimBtn.title = "切换背景亮度（极暗 / 偏暗 / 适中 / 较亮）";
    dimBtn.innerHTML =
      '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>';
    dimBtn.style.cssText =
      "width:28px;height:30px;flex:none;display:flex;align-items:center;justify-content:center;border-radius:6px;border:none;background:transparent;color:rgba(243,244,246,0.52);cursor:pointer;transition:background 0.14s ease,color 0.14s ease;";
    dimBtn.addEventListener("mouseenter", () => {
      dimBtn.style.background = "rgba(255, 255, 255, 0.06)";
      dimBtn.style.color = "#ffffff";
    });
    dimBtn.addEventListener("mouseleave", () => {
      dimBtn.style.background = "transparent";
      dimBtn.style.color = "rgba(243,244,246,0.52)";
    });
    dimBtn.addEventListener("click", () => {
      fetch("http://127.0.0.1:${PORT}/api/bg-dim", { method: "POST" }).catch(() => {});
    });

    const blurBtn = document.createElement("button");
    blurBtn.type = "button";
    blurBtn.title = "切换背景模糊（清晰 / 微雾 / 柔和 / 深模糊）";
    blurBtn.innerHTML =
      '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2.69l5.66 5.66a8 8 0 1 1-11.31 0z"/></svg>';
    blurBtn.style.cssText =
      "width:26px;height:30px;flex:none;display:flex;align-items:center;justify-content:center;border-radius:6px;border:none;background:transparent;color:rgba(243,244,246,0.52);cursor:pointer;transition:background 0.14s ease,color 0.14s ease;";
    blurBtn.addEventListener("mouseenter", () => {
      blurBtn.style.background = "rgba(255, 255, 255, 0.06)";
      blurBtn.style.color = "#ffffff";
    });
    blurBtn.addEventListener("mouseleave", () => {
      blurBtn.style.background = "transparent";
      blurBtn.style.color = "rgba(243,244,246,0.52)";
    });
    blurBtn.addEventListener("click", () => {
      fetch("http://127.0.0.1:${PORT}/api/bg-blur", { method: "POST" }).catch(() => {});
    });

    let matClicks = 0;
    let matClickAt = 0;
    const matBtn = document.createElement("button");
    matBtn.type = "button";
    matBtn.title = "切换玻璃质感（晶曜 / 丝绒 / 极光）· 连点 5 下触发彩蛋";
    matBtn.innerHTML =
      '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 21 9 12 22 3 9 12 2"/><line x1="3" y1="9" x2="21" y2="9"/></svg>';
    matBtn.style.cssText =
      "width:24px;height:30px;flex:none;display:flex;align-items:center;justify-content:center;border-radius:6px;border:none;background:transparent;color:rgba(243,244,246,0.52);cursor:pointer;transition:background 0.14s ease,color 0.14s ease;";
    matBtn.addEventListener("mouseenter", () => {
      matBtn.style.background = "rgba(255, 255, 255, 0.06)";
      matBtn.style.color = "#ffffff";
    });
    matBtn.addEventListener("mouseleave", () => {
      matBtn.style.background = "transparent";
      matBtn.style.color = "rgba(243,244,246,0.52)";
    });
    matBtn.addEventListener("click", () => {
      const now = Date.now();
      if (now - matClickAt < 1400) matClicks += 1;
      else matClicks = 1;
      matClickAt = now;
      if (matClicks >= 5) {
        matClicks = 0;
        triggerThemeResonance("twinstar");
        fetch("http://127.0.0.1:${PORT}/api/easter-egg", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ eggId: "twinstar", themeFx: "twinstar", source: "agy" }),
        }).catch(() => {});
        return;
      }
      fetch("http://127.0.0.1:${PORT}/api/theme-preset", { method: "POST" }).catch(() => {});
    });

    row.style.flexWrap = "wrap";
    row.style.rowGap = "4px";
    toggleBtn.dataset.ghRole = "toggle";
    matBtn.dataset.ghRole = "mat";
    blurBtn.dataset.ghRole = "blur";
    dimBtn.dataset.ghRole = "dim";

    const updBtn = document.createElement("button");
    updBtn.type = "button";
    updBtn.dataset.ghRole = "update";
    updBtn.style.cssText =
      "display:none;align-items:center;gap:3px;border:1px solid rgba(253,230,138,0.48);background:linear-gradient(135deg,rgba(96,165,250,0.22),rgba(245,166,216,0.24));color:#fde68a;cursor:pointer;padding:1.5px 6px;border-radius:999px;font-size:10px;line-height:1.25;white-space:nowrap;flex-shrink:0;transition:all 0.15s ease;";
    updBtn.addEventListener("click", () => {
      if (sidebarUpdateState?.installing) return;
      fetch("http://127.0.0.1:${PORT}/api/update/apply", { method: "POST" }).catch(() => {});
    });

    row.appendChild(wpBtn);
    row.appendChild(toggleBtn);
    row.appendChild(matBtn);
    row.appendChild(blurBtn);
    row.appendChild(dimBtn);
    row.appendChild(updBtn);
    settingsBtn.parentElement.insertBefore(row, settingsBtn);
    renderSidebarState(row);
    applySidebarI18n(row);
  }

  function applySidebarI18n(rowEl) {
    if (!rowEl) return;
    const L = SIDEBAR_I18N[sidebarLang] || SIDEBAR_I18N["zh-CN"] || {};
    const tg = rowEl.querySelector('[data-gh-role="toggle"]');
    const mt = rowEl.querySelector('[data-gh-role="mat"]');
    const bl = rowEl.querySelector('[data-gh-role="blur"]');
    const dm = rowEl.querySelector('[data-gh-role="dim"]');
    const up = rowEl.querySelector('[data-gh-role="update"]');
    const wp = rowEl.querySelector('[data-gh-role="wallpaper"]');
    if (wp) {
      if (L.wallpaperTitle) wp.title = L.wallpaperTitle;
      const wpLabel = wp.querySelector("[data-gh-wp-label]");
      if (wpLabel && L.wallpaper) wpLabel.textContent = L.wallpaper;
    }
    if (tg) {
      tg.title = L.toggleTitle || tg.title;
      if (!tg.__ghLabelNode) {
        const w = document.createTreeWalker(tg, NodeFilter.SHOW_TEXT);
        let n;
        while ((n = w.nextNode())) {
          if (n.nodeValue && n.nodeValue.trim()) { tg.__ghLabelNode = n; break; }
        }
      }
      if (tg.__ghLabelNode && L.hakimi) tg.__ghLabelNode.nodeValue = L.hakimi;
    }
    if (mt && L.matTitle) mt.title = L.matTitle;
    if (bl && L.blurTitle) bl.title = L.blurTitle;
    if (dm && L.dimTitle) dm.title = L.dimTitle;
    if (up) {
      const st = sidebarUpdateState || {};
      const showUpd = Boolean(st.hasUpdate || st.installing);
      up.style.display = showUpd ? "inline-flex" : "none";
      if (showUpd) {
        const rv = st.remoteVersion || "";
        const fmt = (tpl, vars) => String(tpl || "").replace(/\\{(\\w+)\\}/g, (_, k) => (vars[k] !== undefined ? String(vars[k]) : ""));
        up.textContent = (L.updateShort ? fmt(L.updateShort, { v: rv }) : "v" + rv) + (st.installing && typeof st.progressPct === "number" ? " " + st.progressPct + "%" : "");
        up.title = L.updateTitle ? fmt(L.updateTitle, { v: rv }) : "v" + rv;
        up.disabled = Boolean(st.installing);
      }
    }
  }

  let sidebarEs = null;
  let agvPanelOpen = false;
  function connectSidebarEvents() {
    try {
      sidebarEs = new EventSource("http://127.0.0.1:${PORT}/api/events");
      sidebarEs.addEventListener("visibility", (ev) => {
        try {
          const d = JSON.parse(ev.data);
          if (typeof d?.visible === "boolean") {
            sidebarVisible = d.visible;
            renderSidebarState(document.getElementById(SIDEBAR_CTRL_ID));
          }
        } catch {}
      });
      sidebarEs.addEventListener("prefs", (ev) => {
        try {
          const p = JSON.parse(ev.data);
          if (typeof p?.bgEnabled === "boolean" && !sidebarBgPending && p.bgEnabled !== sidebarBgEnabled) {
            sidebarBgEnabled = p.bgEnabled;
            renderSidebarState(document.getElementById(SIDEBAR_CTRL_ID));
          }
          if (typeof p?.bgDim === "number") {
            document.documentElement.style.setProperty("--gh-bg-dim", String(p.bgDim));
          }
          if (typeof p?.bgBlur === "number") {
            const b = p.bgBlur;
            const sc = b <= 0 ? 1 : b <= 6 ? 1.03 : b <= 14 ? 1.06 : 1.09;
            document.documentElement.style.setProperty("--gh-bg-blur", b + "px");
            document.documentElement.style.setProperty("--gh-bg-scale", String(sc));
          }
          if (typeof p?.themePreset === "string") {
            document.documentElement.dataset.ghPreset = p.themePreset;
          }
          if (typeof p?.textureEnabled === "boolean") {
            document.documentElement.dataset.ghTexture = p.textureEnabled ? "1" : "0";
          }
          if (typeof p?.specularGlow === "boolean") {
            document.documentElement.dataset.ghSpecular = p.specularGlow ? "1" : "0";
            if (!p.specularGlow) clearSpecEl();
          }
          if (typeof p?.language === "string") {
            sidebarLang = p.language;
            applySidebarI18n(document.getElementById(SIDEBAR_CTRL_ID));
          }
        } catch {}
      });
      sidebarEs.addEventListener("update-status", (ev) => {
        try {
          const st = JSON.parse(ev.data);
          if (st && typeof st === "object") {
            sidebarUpdateState = st;
            applySidebarI18n(document.getElementById(SIDEBAR_CTRL_ID));
          }
        } catch {}
      });
      sidebarEs.addEventListener("easter-egg", (ev) => {
        try {
          const d = JSON.parse(ev.data);
          if (d?.themeFx) triggerThemeResonance(d.themeFx);
        } catch {}
      });
      sidebarEs.addEventListener("theme-fx", (ev) => {
        try {
          const d = JSON.parse(ev.data);
          if (d?.themeFx) triggerThemeResonance(d.themeFx);
        } catch {}
      });
      sidebarEs.addEventListener("pet-cmd", (ev) => {
        try {
          const d = JSON.parse(ev.data);
          if (d?.cmd === "uiState" && typeof d?.arg?.wandMode === "boolean") {
            agvWandActive = d.arg.wandMode;
          } else if (d?.cmd === "wand") {
            agvWandActive = typeof d?.arg === "boolean" ? d.arg : !agvWandActive;
          }
        } catch {}
      });
      sidebarEs.addEventListener("panel-state", (ev) => {
        try {
          const d = JSON.parse(ev.data);
          if (typeof d?.open === "boolean") agvPanelOpen = d.open;
        } catch {}
      });
      sidebarEs.addEventListener("panel-close", () => {
        agvPanelOpen = false;
      });
    } catch {}
  }
  connectSidebarEvents();

  // --- Antigravity Live AI Task Watcher (DOM -> companion /api/work-state) ---
  let wasRunning = false;
  let lastSentState = "";
  let lastSentAt = 0;
  let lastUserCancelAt = 0;

  const onCancelBtnInteract = (ev) => {
    const btn =
      ev.target && ev.target.closest
        ? ev.target.closest(
            '[data-testid="input-cancel-button"], button.agy-stop-button, button[aria-label*="Cancel ("]'
          )
        : null;
    if (btn) lastUserCancelAt = Date.now();
  };
  const onCancelKeyInteract = (ev) => {
    if (
      wasRunning &&
      ev.ctrlKey &&
      !ev.metaKey &&
      !ev.altKey &&
      (ev.key === "c" || ev.key === "C") &&
      !(window.getSelection && String(window.getSelection()))
    ) {
      lastUserCancelAt = Date.now();
    }
  };
  document.addEventListener("pointerdown", onCancelBtnInteract, true);
  document.addEventListener("keydown", onCancelKeyInteract, true);

  function pushDomWorkState(state, force = false) {
    const now = Date.now();
    if (!force && state === lastSentState && now - lastSentAt < 2500) return;
    lastSentState = state;
    lastSentAt = now;
    fetch("http://127.0.0.1:${PORT}/api/work-state", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ state, source: "dom", windowId: WINDOW_ID }),
    }).catch(() => {});
  }

  // --- Passive Antigravity Active Model, Thinking Effort & Plan Quota Sync (zero layout reflow; instant effort detection!) ---
  let lastQuotaSig = "";
  let lastQuotaScanAt = 0;
  let lastFastModelKey = "";
  let pendingClickedEffort = "";
  let pendingEffortClickUntil = 0;
  let effortCheckTimer1 = null;
  let effortCheckTimer2 = null;

  function parseDomEffortToken(raw) {
    const k = String(raw || "").trim().toLowerCase();
    if (!k) return "";
    if (k === "minimal" || k === "none" || k === "off" || k === "low") return "low";
    if (k === "medium" || k === "standard") return "medium";
    if (k === "high" || k === "thinking") return "high";
    if (k === "xhigh" || k === "extra" || k === "extra high") return "xhigh";
    if (k === "max" || k === "ultra") return "max";
    return "";
  }

  function readActiveModelAndEffortDom() {
    const modelBtn =
      document.querySelector('[data-testid="model-selector-trigger"]') ||
      document.querySelector('button[aria-label^="Select model, current:"]');
    if (!modelBtn) return { activeModel: "", thinkingEffort: "" };
    let activeModel = (modelBtn.getAttribute("data-model-label") || "").trim();
    if (!activeModel) {
      const aria = modelBtn.getAttribute("aria-label") || "";
      const m = aria.match(/current:\\s*([^.]+)/i);
      activeModel = (m ? m[1] : modelBtn.textContent || "").trim();
    }
    activeModel = activeModel.slice(0, 80);

    let thinkingEffort = "";
    const subSpans = modelBtn.querySelectorAll("span.opacity-70");
    for (const sp of subSpans) {
      const cleanedSpan = (sp.textContent || "").replace(/\\s*·\\s*.*$/, "").trim();
      const hit = parseDomEffortToken(cleanedSpan);
      if (hit) {
        thinkingEffort = hit;
        break;
      }
      const tailHit = cleanedSpan.match(/\\b(Minimal|Low|Medium|Standard|High|XHigh|Extra(?:\\s+High)?|Max)\\s*$/i);
      if (tailHit) {
        thinkingEffort = parseDomEffortToken(tailHit[1]);
        if (thinkingEffort) break;
      }
    }
    if (!thinkingEffort && activeModel) {
      const baseClean = activeModel.replace(/\\s*·\\s*[^·]+$/, "").trim();
      const paren = baseClean.match(/\\((minimal|low|medium|standard|high|xhigh|extra(?:\\s+high)?|max|ultra|thinking)(?:\\s+thinking)?\\)\\s*$/i);
      if (paren) thinkingEffort = parseDomEffortToken(paren[1]);
      else {
        const tail = baseClean.match(/\\b(Minimal|Low|Medium|Standard|High|XHigh|Extra(?:\\s+High)?|Max)\\s*$/i);
        if (tail) thinkingEffort = parseDomEffortToken(tail[1]);
      }
    }
    return { activeModel, thinkingEffort };
  }

  function checkModelSelectorFast() {
    const { activeModel, thinkingEffort } = readActiveModelAndEffortDom();
    const clickHint = Date.now() < pendingEffortClickUntil ? pendingClickedEffort : "";
    const eff = clickHint || thinkingEffort;
    const key = activeModel + "|" + eff;
    if (activeModel && key !== lastFastModelKey) {
      const hadPrev = Boolean(lastFastModelKey);
      lastFastModelKey = key;
      scanVisibleQuotaDom(hadPrev);
    }
  }

  const onModelEffortInteract = (ev) => {
    const t = ev.target && ev.target.closest ? ev.target : null;
    if (!t) return;
    if (ev.type === "keydown" && ev.key !== "Enter" && ev.key !== " ") return;
    const menuItem = t.closest('[role="menuitem"], [role="menuitemradio"], [data-testid^="model-selector-"]');
    const opt =
      t.closest('[data-testid="model-selector-effort-option"]') ||
      (menuItem && menuItem.querySelector ? menuItem.querySelector('[data-testid="model-selector-effort-option"]') : null);
    if (!opt && !menuItem && !t.closest('[role="menu"], [role="listbox"]')) return;
    if (opt) {
      const parsed = parseDomEffortToken(opt.getAttribute("data-effort") || opt.textContent || "");
      if (parsed) {
        pendingClickedEffort = parsed;
        pendingEffortClickUntil = Date.now() + 1600;
      }
    }
    if (effortCheckTimer1) clearTimeout(effortCheckTimer1);
    if (effortCheckTimer2) clearTimeout(effortCheckTimer2);
    effortCheckTimer1 = setTimeout(checkModelSelectorFast, 40);
    effortCheckTimer2 = setTimeout(checkModelSelectorFast, 160);
  };
  document.addEventListener("click", onModelEffortInteract, true);
  document.addEventListener("keydown", onModelEffortInteract, true);

  function scanVisibleQuotaDom(force = false) {
    try {
      const now = Date.now();
      if (!force && now - lastQuotaScanAt < 3500) return Promise.resolve(false);
      lastQuotaScanAt = now;

      const { activeModel, thinkingEffort: domEffort } = readActiveModelAndEffortDom();
      const explicitEffortClick = Boolean(now < pendingEffortClickUntil && pendingClickedEffort);
      const thinkingEffort = explicitEffortClick ? pendingClickedEffort : domEffort;
      if (explicitEffortClick) {
        pendingClickedEffort = "";
        pendingEffortClickUntil = 0;
      }
      if (activeModel) {
        lastFastModelKey = activeModel + "|" + thinkingEffort;
      }

      let planName = "";
      let credits = "";
      const models = [];
      const seenModels = new Set();

      // Only inspect open [role="dialog"] (Settings -> Models), NEVER document.body.innerText!
      let fullTxt = "";
      const dialogs = document.querySelectorAll('[role="dialog"]');
      for (const dlg of dialogs) {
        const t = dlg.innerText || "";
        if (/Weekly Limit Remaining|Five Hour Limit Remaining|5-Hour Limit Remaining/i.test(t)) {
          fullTxt = t;
          break;
        }
      }
      if (fullTxt) {
        const pm = fullTxt.match(/\\b(Google AI (?:Ultra|Pro|Plus)|Antigravity (?:Ultra|Pro|Plus)|Enterprise)\\b/i);
        if (pm) planName = pm[1];
        const cm = fullTxt.match(/AI\\s*Credits?\\s*[:：]?\\s*([\\$¥]?\\d[\\d,.]*(?:\\s*\\/\\s*[\\$¥]?\\d[\\d,.]*)?)/i);
        if (cm) credits = cm[1];

        const lines = fullTxt.split(/\\r?\\n/).map((s) => s.trim()).filter(Boolean);
        let curGroup = "";
        let curRow = null;
        const flushRow = () => {
          if (curRow && Number.isFinite(curRow.pct)) {
            const label = curRow.group ? (curRow.group + " · " + curRow.windowLabel) : curRow.windowLabel;
            if (!seenModels.has(label)) {
              seenModels.add(label);
              models.push({
                name: label,
                group: curRow.group,
                window: curRow.window,
                pct: Math.max(0, Math.min(100, Math.round(curRow.pct))),
                reset: curRow.reset || "",
              });
            }
          }
          curRow = null;
        };

        for (let i = 0; i < lines.length; i++) {
          const line = lines[i];
          if (/^Gemini\\s+Models?$/i.test(line)) { flushRow(); curGroup = "Gemini"; continue; }
          if (/^Claude\\s+and\\s+GPT\\s+models?$/i.test(line) || /^Claude\\b.*models?$/i.test(line)) {
            flushRow(); curGroup = "Claude/GPT"; continue;
          }
          if (/^Weekly\\s+Limit\\s+Remaining/i.test(line)) {
            flushRow();
            const inlinePct = line.match(/(\\d{1,3})\\s*%/);
            curRow = { group: curGroup || "Antigravity", window: "weekly", windowLabel: "周额度", pct: inlinePct ? Number(inlinePct[1]) : NaN, reset: "" };
            continue;
          }
          if (/^(?:Five\\s+Hour|5[-\\s]?Hour)\\s+Limit\\s+Remaining/i.test(line)) {
            flushRow();
            const inlinePct = line.match(/(\\d{1,3})\\s*%/);
            curRow = { group: curGroup || "Antigravity", window: "5h", windowLabel: "5h额度", pct: inlinePct ? Number(inlinePct[1]) : NaN, reset: "" };
            continue;
          }
          if (curRow) {
            const pctMatch = line.match(/^(\\d{1,3})\\s*%$/);
            if (pctMatch && !Number.isFinite(curRow.pct)) {
              curRow.pct = Number(pctMatch[1]);
              continue;
            }
            const refMatch = line.match(/(?:fully\\s+)?(?:refresh|reset)s?\\s+in\\s+([^.。]+)/i);
            if (refMatch && !curRow.reset) {
              curRow.reset =
                refMatch[1]
                  .replace(/\\s*days?/gi, "天")
                  .replace(/\\s*hours?/gi, "小时")
                  .replace(/\\s*minutes?/gi, "分")
                  .replace(/\\s*,\\s*/g, "")
                  .trim() + "后刷新";
              continue;
            }
            if (line.length > 60 && !/used\\s+some|limit|refresh|reset/i.test(line)) {
              flushRow();
            }
          }
        }
        flushRow();
      }

      const sigObj = {};
      if (activeModel) sigObj.activeModel = activeModel;
      if (thinkingEffort) sigObj.thinkingEffort = thinkingEffort;
      if (planName) sigObj.planName = planName;
      if (credits) sigObj.credits = credits;
      if (models.length > 0) sigObj.models = models;
      const sig = JSON.stringify(sigObj);
      if (sig === "{}" || (!force && sig === lastQuotaSig)) return Promise.resolve(false);
      lastQuotaSig = sig;
      return fetch("http://127.0.0.1:${PORT}/api/quota-snapshot", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...sigObj, explicitEffortClick, windowId: WINDOW_ID }),
      }).then((r) => r.ok).catch(() => { lastQuotaSig = ""; return false; });
    } catch { return Promise.resolve(false); }
  }
  window.__ghScanQuotaNow = scanVisibleQuotaDom;

  function detectTaskState() {
    ensureComposerObserver();
    ensureSidebarControl();
    ensureSidebarArtMounted();
    checkModelSelectorFast();
    scanVisibleQuotaDom();
    const cancelBtn =
      document.querySelector('[data-testid="input-cancel-button"]') ||
      document.querySelector("button.agy-stop-button") ||
      document.querySelector('button[aria-label="Cancel (⌃C)"]') ||
      document.querySelector('button[aria-label*="Cancel ("]') ||
      document.querySelector('button[aria-label*="Permissions cannot be changed while the agent is running"]');
    const isRunning = Boolean(cancelBtn);
    const latestTurn = document.querySelector('[data-turn-content="latest"]');

    if (isRunning) {
      wasRunning = true;
      if (latestTurn) {
        const btns = Array.from(latestTurn.querySelectorAll("button"));
        const waitingApproval = btns.some((b) => {
          const t = (b.textContent || "").trim();
          return /^(Proceed|Approve|Allow|Submit|Reject|Confirm|Accept|Allow Once|Always Allow|继续|允许|批准|提交)$/i.test(t);
        });
        if (waitingApproval) {
          pushDomWorkState("wait");
          return;
        }
      }
      const subagentActive = Boolean(document.querySelector('button[aria-label="Stop subagent"]'));
      const toolElapsedActive = Boolean(
        latestTurn && latestTurn.querySelector('[data-testid="tool-group-elapsed"]')
      );
      const toolGroupShimmer = Boolean(
        latestTurn && latestTurn.querySelector('[data-testid="tool-group-collapsible"] .animate-shimmer-text')
      );
      const thinkingTrigger = latestTurn
        ? latestTurn.querySelector('[data-testid="thinking-collapsible-trigger"]')
        : null;
      const thinkingShimmer = Boolean(
        thinkingTrigger &&
          (thinkingTrigger.querySelector(".animate-shimmer-text") ||
            thinkingTrigger.classList.contains("animate-shimmer-text"))
      );
      const nonThinkShimmer = Array.from(
        latestTurn ? latestTurn.querySelectorAll(".animate-shimmer-text") : []
      ).some((el) => {
        if (el.closest('[data-testid="thinking-collapsible-trigger"]')) return false;
        const txt = (el.textContent || "").trim();
        return Boolean(txt) && !/^Thinking\\b/i.test(txt);
      });
      const latestText = latestTurn ? (latestTurn.textContent || "").slice(-600) : "";
      const textToolHint = /(Running command|Executing|Calling tool|Searching|Reading file|Editing file|Writing file|Browser Step|\\bRan |\\bAnalyzed |\\bEdited |\\bExplored )/i.test(
        latestText
      );
      const runningTool =
        subagentActive || toolElapsedActive || toolGroupShimmer || nonThinkShimmer || textToolHint;
      if (runningTool) {
        pushDomWorkState("tool");
      } else if (thinkingShimmer) {
        pushDomWorkState("think");
      } else {
        const hasCompletedStep = Boolean(
          latestTurn &&
            latestTurn.querySelector('[data-testid="tool-group-collapsible"], [data-testid="thinking-collapsible-trigger"]')
        );
        pushDomWorkState(hasCompletedStep ? "result" : "think");
      }
      return;
    }

    if (wasRunning) {
      wasRunning = false;
      if (Date.now() - lastUserCancelAt < 4500) {
        lastUserCancelAt = 0;
        pushDomWorkState("idle", true);
        return;
      }
      const hasErr = Boolean(
        latestTurn &&
          latestTurn.querySelector('[data-status="error"], [data-state="error"], [role="alert"].text-destructive')
      );
      pushDomWorkState(hasErr ? "error" : "success", true);
      return;
    }

    if (!lastSentState) {
      lastSentState = "idle";
    }
  }

  // --- Cross-Platform Embedded Floating Pet & Quick-Panel Host (fallback when native host disabled) ---
  let cleanupEmbeddedPet = null;
  let embeddedClosePanel = null;
  document.getElementById(PET_HOST_ID)?.remove();
  document.getElementById(PANEL_HOST_ID)?.remove();
  document.getElementById(DRAG_SHIELD_ID)?.remove();
  if (USE_EMBEDDED_PET) {

    const PET_ORIGIN = "http://127.0.0.1:${PORT}";
    const ASPECT = 1.5;
    const EXTRA_H = 104;
    const MIN_STAGE_W = 432;
    const PANEL_W = 400;
    const PANEL_H = 384;
    const calcEmbW = (sz) => Math.max(MIN_STAGE_W, Math.round(sz * ASPECT) + 56);
    let petSizeH = INIT_PET_SIZE;
    let petW = calcEmbW(petSizeH);
    let petH = Math.round(petSizeH + EXTRA_H);
    let petX = Math.max(12, window.innerWidth - petW - 14);
    let petY = Math.max(12, window.innerHeight - petH - 28);
    let savedFullPos = { x: petX, y: petY };
    let floatOffX = 0;
    let floatOffY = 0;
    let embVisible = INIT_PET_VISIBLE;
    let embOrb = false;
    let embPanelOpen = false;
    let embWand = false;
    let embDragging = false;
    let dragGrabX = 0;
    let dragGrabTopY = 0;
    let dragLastX = 0;
    let dragLastY = 0;
    let dragLastMoveMs = 0;
    let dragTargetX = petX;
    let dragTargetY = petY;
    let dragCurX = petX;
    let dragCurY = petY;
    let embDragRaf = 0;
    let embDragLastFrameMs = 0;
    let embDragVelX = 0;
    let embDragVelY = 0;
    let dragLastTiltAt = 0;
    let dragTiltZeroSent = true;
    let dragShakeDir = 0;
    let dragShakeFlips = 0;
    let dragShakeAt = 0;
    let dragDizzySent = false;
    let lastEdgeAt = 0;
    let embWasInside = false;
    let embLastProbeAt = 0;
    let embAlphaW = 0;
    let embAlphaH = 0;
    let embAlphaBits = null;
    let embCoastRaf = 0;
    let embStrolling = false;
    let embStrollVx = 0;
    let embStrollVy = 0;
    let embStrollSubX = petX;
    let embStrollSubY = petY;
    let embStrollLastMs = 0;
    let embStrollRaf = 0;
    let petInteractive = false;

    const petHost = document.createElement("div");
    petHost.id = PET_HOST_ID;
    petHost.style.cssText =
      "position:fixed;left:0;top:0;z-index:2147483644;pointer-events:none;will-change:transform;background:transparent;";
    const petFrame = document.createElement("iframe");
    petFrame.src = PET_ORIGIN + "/pet-window.html";
    petFrame.allow = "autoplay";
    petFrame.setAttribute("allowtransparency", "true");
    petFrame.style.cssText =
      "width:100%;height:100%;border:none;background:transparent;display:block;pointer-events:none;color-scheme:normal;";
    petHost.appendChild(petFrame);

    const panelHost = document.createElement("div");
    panelHost.id = PANEL_HOST_ID;
    panelHost.style.cssText =
      "position:fixed;left:0;top:0;width:" + PANEL_W + "px;height:" + PANEL_H + "px;z-index:2147483645;display:none;pointer-events:auto;background:transparent;";
    const panelFrame = document.createElement("iframe");
    panelFrame.src = PET_ORIGIN + "/pet-window.html?view=panel";
    panelFrame.allow = "autoplay";
    panelFrame.setAttribute("allowtransparency", "true");
    panelFrame.style.cssText =
      "width:100%;height:100%;border:none;background:transparent;display:block;pointer-events:auto;color-scheme:normal;";
    panelHost.appendChild(panelFrame);

    const dragShield = document.createElement("div");
    dragShield.id = DRAG_SHIELD_ID;
    dragShield.style.cssText =
      "position:fixed;inset:0;z-index:2147483647;display:none;cursor:grabbing;background:transparent;";

    document.body.appendChild(petHost);
    document.body.appendChild(panelHost);
    document.body.appendChild(dragShield);

    function sendToPet(call, arg) {
      try {
        if (petFrame.contentWindow) {
          petFrame.contentWindow.postMessage({ __ghPetHost: true, call, arg }, PET_ORIGIN);
        }
      } catch {}
    }

    function applyPetBox() {
      const w = embOrb ? 52 : petW;
      const h = embOrb ? 52 : petH;
      petHost.style.width = w + "px";
      petHost.style.height = h + "px";
      const rx = Math.round(petX + (embOrb ? 0 : floatOffX));
      const ry = Math.round(petY - (embOrb ? 0 : floatOffY));
      petHost.style.transform = "translate3d(" + rx + "px," + ry + "px,0)";
      petHost.style.display = embVisible || embOrb ? "block" : "none";
      if (embPanelOpen) positionEmbPanel();
    }

    function positionEmbPanel() {
      let px = Math.round(petX + (petW - PANEL_W) / 2);
      px = Math.max(8, Math.min(window.innerWidth - PANEL_W - 8, px));
      let py = Math.round(petY - PANEL_H + 6);
      if (py < 8) {
        const belowY = Math.round(petY + petH - 6);
        py = belowY + PANEL_H <= window.innerHeight - 8 ? belowY : 8;
      }
      panelHost.style.transform = "translate3d(" + px + "px," + py + "px,0)";
    }

    function setEmbPanel(open) {
      const next = embOrb ? false : Boolean(open);
      embPanelOpen = next;
      agvPanelOpen = next;
      panelHost.style.display = next ? "block" : "none";
      if (next) positionEmbPanel();
      fetch(PET_ORIGIN + "/api/panel-state", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ open: next }),
      }).catch(() => {});
    }
    embeddedClosePanel = () => { if (embPanelOpen) setEmbPanel(false); };

    function setPetInteractive(on) {
      const next = Boolean(on);
      if (next === petInteractive) return;
      petInteractive = next;
      petFrame.style.pointerEvents = next ? "auto" : "none";
    }

    function stopEmbStroll() {
      embStrolling = false;
      embStrollVx = 0;
      embStrollVy = 0;
      if (embStrollRaf) {
        cancelAnimationFrame(embStrollRaf);
        embStrollRaf = 0;
      }
    }

    function runEmbStroll(now) {
      if (!embStrolling || embDragging || embOrb || !embVisible) {
        embStrollRaf = 0;
        return;
      }
      const dtSec = embStrollLastMs > 0 ? Math.min(0.05, Math.max(0, (now - embStrollLastMs) / 1000)) : 0.016;
      embStrollLastMs = now;
      if (Math.abs(embStrollSubX - petX) > 3) embStrollSubX = petX;
      if (Math.abs(embStrollSubY - petY) > 3) embStrollSubY = petY;
      const minX = 12;
      const maxX = Math.max(minX, window.innerWidth - petW - 12);
      const minY = 12;
      const maxY = Math.max(minY, window.innerHeight - petH - 12);
      let rawX = embStrollSubX + embStrollVx * dtSec;
      let rawY = embStrollSubY + embStrollVy * dtSec;
      let hitH = "";
      let hitV = "";
      if (embStrollVx < 0 && rawX <= minX) {
        rawX = minX;
        hitH = "left";
      } else if (embStrollVx > 0 && rawX >= maxX) {
        rawX = maxX;
        hitH = "right";
      }
      if (embStrollVy < 0 && rawY <= minY) {
        rawY = minY;
        hitV = "top";
      } else if (embStrollVy > 0 && rawY >= maxY) {
        rawY = maxY;
        hitV = "bottom";
      }
      embStrollSubX = rawX;
      embStrollSubY = rawY;
      petX = Math.round(rawX);
      petY = Math.round(rawY);
      savedFullPos = { x: petX, y: petY };
      applyPetBox();
      const hitSide = hitH && hitV ? (hitH + "-" + hitV) : (hitH || hitV);
      if (hitSide) {
        stopEmbStroll();
        sendToPet("__petOnBoundary", hitSide);
        return;
      }
      embStrollRaf = requestAnimationFrame(runEmbStroll);
    }

    function decodeEmbAlphaHex(w, h, hex) {
      const total = w * h;
      if (!total || !hex || typeof hex !== "string") return;
      const arr = new Uint8Array(total);
      for (let i = 0; i < hex.length; i++) {
        const nib = parseInt(hex.charAt(i), 16) || 0;
        const base = i * 4;
        for (let b = 0; b < 4; b++) {
          if (base + b < total) arr[base + b] = (nib >> b) & 1;
        }
      }
      embAlphaW = w;
      embAlphaH = h;
      embAlphaBits = arr;
    }

    function checkEmbSyncAlpha(rx, ry) {
      const catW = Math.round(petSizeH * ASPECT);
      const catX0 = (petW - catW) / 2;
      const nx = (rx - catX0) / catW;
      const ny = (ry - 50) / petSizeH;
      if (nx < 0 || nx > 1 || ny < 0 || ny > 1) return false;
      if (embAlphaBits && embAlphaW > 0 && embAlphaH > 0) {
        const fx = nx * embAlphaW - 0.5;
        const fy = ny * embAlphaH - 0.5;
        const x0 = Math.max(0, Math.min(embAlphaW - 1, Math.floor(fx)));
        const y0 = Math.max(0, Math.min(embAlphaH - 1, Math.floor(fy)));
        const x1 = Math.min(embAlphaW - 1, x0 + 1);
        const y1 = Math.min(embAlphaH - 1, y0 + 1);
        for (let py = y0; py <= y1; py++) {
          for (let px = x0; px <= x1; px++) {
            if (embAlphaBits[py * embAlphaW + px]) return true;
          }
        }
        return false;
      }
      return nx >= 0.35 && nx <= 0.65 && ny >= 0.22 && ny <= 0.96;
    }

    function stepEmbDragFollow(now) {
      if (!embDragging) {
        embDragRaf = 0;
        return;
      }
      const dt = embDragLastFrameMs > 0 ? Math.min(0.04, Math.max(0.004, (now - embDragLastFrameMs) / 1000)) : 0.016;
      embDragLastFrameMs = now;
      if (now - dragLastMoveMs > 28) {
        const decay = Math.exp(-dt * 16);
        embDragVelX *= decay;
        embDragVelY *= decay;
        if (Math.abs(embDragVelX) < 0.04) embDragVelX = 0;
        if (Math.abs(embDragVelY) < 0.04) embDragVelY = 0;
      }
      const movingTilt = Math.abs(embDragVelX) >= 0.14 || Math.abs(embDragVelY) >= 0.14;
      if (movingTilt && now - dragLastTiltAt >= 16) {
        dragLastTiltAt = now;
        dragTiltZeroSent = false;
        sendToPet("__petDragTilt", { vx: Number(embDragVelX.toFixed(2)), vy: Number(embDragVelY.toFixed(2)) });
      } else if (!movingTilt && !dragTiltZeroSent && now - dragLastTiltAt >= 16) {
        dragLastTiltAt = now;
        dragTiltZeroSent = true;
        sendToPet("__petDragTilt", { vx: 0, vy: 0 });
      }
      embDragRaf = requestAnimationFrame(stepEmbDragFollow);
    }

    function endEmbDrag(notifyPet = true) {
      if (!embDragging) return;
      embDragging = false;
      dragShield.style.display = "none";
      if (embDragRaf) { cancelAnimationFrame(embDragRaf); embDragRaf = 0; }
      const rvx = Math.max(-18, Math.min(18, embDragVelX));
      const rvy = Math.max(-18, Math.min(18, embDragVelY));
      embDragVelX = 0;
      embDragVelY = 0;
      dragTiltZeroSent = true;
      if (embCoastRaf) { cancelAnimationFrame(embCoastRaf); embCoastRaf = 0; }
      if (notifyPet) {
        sendToPet("__petDragEnd", { vx: Number(rvx.toFixed(1)), vy: Number(rvy.toFixed(1)) });
        if (Math.abs(rvx) >= 1.6 && !embOrb) {
          let cvx = Math.max(-4.2, Math.min(4.2, rvx * 0.24));
          let subX = petX;
          let lastCoastMs = performance.now();
          const coastUntil = lastCoastMs + 135;
          const stepCoast = (now) => {
            if (embDragging || now >= coastUntil || Math.abs(cvx) < 0.18) {
              embCoastRaf = 0;
              return;
            }
            const dt = Math.min(0.04, Math.max(0.004, (now - lastCoastMs) / 1000));
            lastCoastMs = now;
            const stepScale = dt / 0.008;
            const padX = Math.round(petW * 0.14);
            const minX = -padX;
            const maxX = window.innerWidth - petW + padX;
            let rawX = subX + cvx * stepScale;
            if (rawX <= minX || rawX >= maxX) {
              rawX = Math.max(minX, Math.min(maxX, rawX));
              cvx = 0;
            }
            subX = rawX;
            cvx *= Math.exp(-dt * 18);
            const nx = Math.round(subX);
            if (nx !== petX) {
              petX = nx;
              savedFullPos = { x: petX, y: petY };
              embStrollSubX = petX;
              applyPetBox();
            }
            embCoastRaf = requestAnimationFrame(stepCoast);
          };
          embCoastRaf = requestAnimationFrame(stepCoast);
        }
      }
    }

    const onShieldMove = (ev) => {
      if (!embDragging) return;
      if ((ev.buttons & 1) === 0) {
        endEmbDrag(true);
        return;
      }
      const nowPerf = performance.now();
      const dtMove = dragLastMoveMs > 0 ? Math.min(0.04, Math.max(0.006, (nowPerf - dragLastMoveMs) / 1000)) : 0.008;
      dragLastMoveMs = nowPerf;
      const normScale = 0.008 / dtMove;
      const dx = Math.max(-26, Math.min(26, (ev.clientX - dragLastX) * normScale));
      const dy = Math.max(-26, Math.min(26, (ev.clientY - dragLastY) * normScale));
      dragLastX = ev.clientX;
      dragLastY = ev.clientY;
      embDragVelX = embDragVelX * 0.60 + dx * 0.40;
      embDragVelY = embDragVelY * 0.60 + dy * 0.40;
      const padX = Math.round(petW * 0.14);
      const minX = -padX;
      const maxX = window.innerWidth - petW + padX;
      const minY = -10;
      const maxY = window.innerHeight - petH + 10;
      const nx = Math.max(minX, Math.min(maxX, Math.round(ev.clientX - dragGrabX)));
      const ny = Math.max(minY, Math.min(maxY, Math.round(ev.clientY - dragGrabTopY)));
      if (nx !== petX || ny !== petY) {
        petX = nx;
        petY = ny;
        savedFullPos = { x: nx, y: ny };
        embStrollSubX = nx;
        embStrollSubY = ny;
        applyPetBox();
      }
      const nowMs = Date.now();
      if (Math.abs(dx) >= 5) {
        const dir = dx > 0 ? 1 : -1;
        if (nowMs - dragShakeAt > 1500) {
          dragShakeFlips = 0;
          dragShakeAt = nowMs;
        }
        if (dragShakeDir !== 0 && dir !== dragShakeDir) {
          dragShakeFlips += 1;
          if (dragShakeFlips >= 5 && !dragDizzySent) {
            dragDizzySent = true;
            sendToPet("__petOnShakeDizzy");
          }
        }
        dragShakeDir = dir;
      }
      if (nowMs - lastEdgeAt > 2200) {
        let edgeHit = "";
        if (ny <= minY + 4) edgeHit = "top";
        else if (nx <= minX + 6) edgeHit = "left";
        else if (nx >= maxX - 6) edgeHit = "right";
        if (edgeHit) {
          lastEdgeAt = nowMs;
          sendToPet("__petOnEdge", edgeHit);
        }
      }
    };
    const onShieldUp = () => endEmbDrag(true);
    dragShield.addEventListener("pointermove", onShieldMove);
    dragShield.addEventListener("pointerup", onShieldUp);
    dragShield.addEventListener("mouseup", onShieldUp);

    const onHostHoverMove = (ev) => {
      if (embDragging || (!embVisible && !embOrb)) return;
      if (petInteractive && (ev.buttons & 1) !== 0) return;
      if (embOrb || embWand) {
        const w = embOrb ? 52 : petW;
        const h = embOrb ? 52 : petH;
        const wx = ev.clientX - petX;
        const wy = ev.clientY - petY;
        const over = wx >= 0 && wx <= w && wy >= 0 && wy <= h;
        setPetInteractive(over);
        if (embWand && !embOrb) {
          const near = wx >= -160 && wx <= w + 160 && wy >= -90 && wy <= h + 90;
          sendToPet("__petWandMove", { x: wx, y: wy, inside: over, near });
        }
        return;
      }
      const rx = ev.clientX - (petX + floatOffX);
      const ry = ev.clientY - (petY - floatOffY);
      if (rx < 0 || rx > petW || ry < 0 || ry > petH) {
        setPetInteractive(false);
        if (embWasInside) {
          embWasInside = false;
          sendToPet("__petNativeLeave");
        }
        return;
      }
      const firstIn = !embWasInside;
      embWasInside = true;
      if (firstIn) {
        setPetInteractive(checkEmbSyncAlpha(rx, ry));
      }
      const nowHoverMs = performance.now();
      if (nowHoverMs - embLastProbeAt >= 18) {
        embLastProbeAt = nowHoverMs;
        sendToPet("__petNativeProbe", { x: rx, y: ry });
      }
    };
    window.addEventListener("mousemove", onHostHoverMove, { passive: true });

    const onHostResize = () => {
      const padX = Math.round(petW * 0.25);
      petX = Math.max(-padX, Math.min(window.innerWidth - petW + padX, petX));
      petY = Math.max(-16, Math.min(window.innerHeight - petH + 24, petY));
      savedFullPos = { x: petX, y: petY };
      applyPetBox();
    };
    window.addEventListener("resize", onHostResize);
    window.addEventListener("blur", onShieldUp);

    const onPetMessage = (ev) => {
      if (ev.origin !== PET_ORIGIN) return;
      const d = ev.data;
      if (!d || d.__ghPet !== true || !d.payload) return;
      const msg = d.payload;
      const type = String(msg.type || "");
      if (type === "dragStart") {
        if (embOrb) return;
        stopEmbStroll();
        if (embCoastRaf) { cancelAnimationFrame(embCoastRaf); embCoastRaf = 0; }
        floatOffX = 0;
        floatOffY = 0;
        embDragging = true;
        embDragVelX = 0;
        embDragVelY = 0;
        dragTiltZeroSent = true;
        setPetInteractive(true);
        dragGrabX = Number.isFinite(Number(msg.grabX)) ? Number(msg.grabX) : petW / 2;
        const rawGrabY = Number.isFinite(Number(msg.grabY)) ? Number(msg.grabY) : petH / 2;
        dragGrabTopY = petH - rawGrabY;
        dragTargetX = petX;
        dragTargetY = petY;
        dragCurX = petX;
        dragCurY = petY;
        dragLastX = petX + dragGrabX;
        dragLastY = petY + dragGrabTopY;
        dragLastMoveMs = performance.now();
        embDragLastFrameMs = dragLastMoveMs;
        dragShakeDir = 0;
        dragShakeFlips = 0;
        dragShakeAt = Date.now();
        dragDizzySent = false;
        dragShield.style.display = "block";
        if (embDragRaf) cancelAnimationFrame(embDragRaf);
        embDragRaf = requestAnimationFrame(stepEmbDragFollow);
      } else if (type === "dragRelease") {
        endEmbDrag(true);
      } else if (type === "dragCancel") {
        endEmbDrag(false);
      } else if (type === "alphaMask") {
        decodeEmbAlphaHex(Number(msg.w) || 0, Number(msg.h) || 0, msg.hex);
      } else if (type === "probeHit") {
        if (embWasInside && !embDragging && !embWand && !embOrb) {
          setPetInteractive(Boolean(msg.hit));
        }
      } else if (type === "setWand") {
        embWand = Boolean(msg.active);
        if (embWand) setPetInteractive(true);
        else if (!embDragging && !embOrb) setPetInteractive(false);
      } else if (type === "strollState") {
        const vx = Number(msg.vx) || 0;
        const vy = Number(msg.vy) || 0;
        if (msg.active && !embOrb && !embDragging && (Math.abs(vx) > 0.1 || Math.abs(vy) > 0.1)) {
          embStrolling = true;
          embStrollVx = vx;
          embStrollVy = vy;
          embStrollLastMs = performance.now();
          if (!embStrollRaf) embStrollRaf = requestAnimationFrame(runEmbStroll);
        } else {
          stopEmbStroll();
        }
      } else if (type === "floatOffset") {
        if (embOrb || embDragging) return;
        floatOffX = Number(msg.x) || 0;
        floatOffY = Number(msg.y) || 0;
        applyPetBox();
      } else if (type === "setSize") {
        const nextSz = Math.max(180, Math.min(340, Math.round(Number(msg.size) || 240)));
        if (nextSz === petSizeH) return;
        const oldW = petW;
        const oldH = petH;
        petSizeH = nextSz;
        petW = calcEmbW(petSizeH);
        petH = Math.round(petSizeH + EXTRA_H);
        petX = Math.round(petX + (oldW - petW) / 2);
        petY = Math.round(petY + (oldH - petH));
        onHostResize();
      } else if (type === "panelToggle") {
        setEmbPanel(!embPanelOpen);
      } else if (type === "panel") {
        setEmbPanel(Boolean(msg.open));
      } else if (type === "dock") {
        stopEmbStroll();
        floatOffX = 0;
        floatOffY = 0;
        const bx = petX;
        const by = petY;
        petX = Math.max(12, window.innerWidth - petW - 14);
        petY = Math.max(12, window.innerHeight - petH - 28);
        savedFullPos = { x: petX, y: petY };
        embStrollSubX = petX;
        embStrollSubY = petY;
        applyPetBox();
        const dist = Math.round(Math.hypot(petX - bx, petY - by));
        sendToPet("__petOnDock", dist);
      } else if (type === "focusAgy") {
        window.focus();
      } else if (type === "hide") {
        stopEmbStroll();
        setEmbPanel(false);
        embVisible = false;
        if (msg.orb) {
          if (!embOrb) {
            savedFullPos = { x: petX, y: petY };
            embOrb = true;
            petX = Math.max(8, savedFullPos.x + petW - 60);
            petY = Math.max(8, savedFullPos.y + petH - 60);
          }
        } else {
          embOrb = false;
        }
        applyPetBox();
      } else if (type === "show") {
        embVisible = true;
        if (embOrb) {
          embOrb = false;
          petX = savedFullPos.x;
          petY = savedFullPos.y;
        }
        applyPetBox();
        if (msg.entrance) {
          fetch(PET_ORIGIN + "/api/pet-entrance", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ reason: "summon" }),
          }).catch(() => {});
        }
      } else if (type === "close" || type === "quit") {
        stopEmbStroll();
        setEmbPanel(false);
        embVisible = false;
        embOrb = Boolean(msg.orb);
        applyPetBox();
        fetch(PET_ORIGIN + "/api/pet-visibility", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ visible: false }),
        }).catch(() => {});
      }
    };
    window.addEventListener("message", onPetMessage);
    applyPetBox();

    cleanupEmbeddedPet = () => {
      stopEmbStroll();
      if (embDragRaf) { cancelAnimationFrame(embDragRaf); embDragRaf = 0; }
      if (embCoastRaf) { cancelAnimationFrame(embCoastRaf); embCoastRaf = 0; }
      window.removeEventListener("message", onPetMessage);
      window.removeEventListener("mousemove", onHostHoverMove);
      window.removeEventListener("resize", onHostResize);
      window.removeEventListener("blur", onShieldUp);
      dragShield.removeEventListener("pointermove", onShieldMove);
      dragShield.removeEventListener("pointerup", onShieldUp);
      dragShield.removeEventListener("mouseup", onShieldUp);
      petHost.remove();
      panelHost.remove();
      dragShield.remove();
    };
  }

  // Click anywhere inside Antigravity cleanly dismisses the pet quick panel ONLY when the panel is actually open
  const onAgyPointerDown = (ev) => {
    if (!agvPanelOpen) return;
    if (
      ev.target &&
      ev.target.closest &&
      (ev.target.closest("#" + SIDEBAR_CTRL_ID) ||
        ev.target.closest("#" + PET_HOST_ID) ||
        ev.target.closest("#" + PANEL_HOST_ID))
    ) {
      return;
    }
    agvPanelOpen = false;
    if (typeof embeddedClosePanel === "function") embeddedClosePanel();
    fetch("http://127.0.0.1:${PORT}/api/panel-close", { method: "POST" }).catch(() => {});
  };
  document.addEventListener("pointerdown", onAgyPointerDown, true);

  const taskWatchInterval = setInterval(detectTaskState, 700);
  detectTaskState();

  window.__geminiHakimiLoopVersion = TARGET_VERSION;
  window.__geminiHakimiLoopCleanup = () => {
    if (typeof cleanupEmbeddedPet === "function") cleanupEmbeddedPet();
    if (frameTimer) clearTimeout(frameTimer);
    if (fxVeilTimer) clearTimeout(fxVeilTimer);
    if (specRaf) cancelAnimationFrame(specRaf);
    if (artRaf) cancelAnimationFrame(artRaf);
    clearSpecEl();
    clearInterval(frameInterval);
    clearInterval(taskWatchInterval);
    document.removeEventListener("pointerdown", onAgyPointerDown, true);
    document.removeEventListener("pointerdown", onCancelBtnInteract, true);
    document.removeEventListener("keydown", onCancelKeyInteract, true);
    document.removeEventListener("click", onModelEffortInteract, true);
    document.removeEventListener("keydown", onModelEffortInteract, true);
    if (effortCheckTimer1) clearTimeout(effortCheckTimer1);
    if (effortCheckTimer2) clearTimeout(effortCheckTimer2);
    document.removeEventListener("pointermove", onSpecMove);
    document.removeEventListener("pointerleave", onSpecLeave);
    document.removeEventListener("keydown", onKonamiKey, true);
    document.removeEventListener("compositionstart", onComposerCameoInput, true);
    document.removeEventListener("compositionupdate", onComposerCameoInput, true);
    document.removeEventListener("compositionend", onComposerCameoInput, true);
    document.removeEventListener("beforeinput", onComposerCameoInput, true);
    document.removeEventListener("input", onComposerCameoInput, true);
    document.removeEventListener("paste", onComposerCameoInput, true);
    document.removeEventListener("focusin", onComposerCameoInput, true);
    document.removeEventListener("focusout", onComposerCameoInput, true);
    if (cameoSyncTimer) clearTimeout(cameoSyncTimer);
    if (cameoLateTimer) clearTimeout(cameoLateTimer);
    if (cameoObserver) cameoObserver.disconnect();
    document.removeEventListener("keydown", onSnowKeyDown, true);
    document.removeEventListener("input", onSnowInput, true);
    document.removeEventListener("compositionupdate", onSnowInput, true);
    if (window.__ghOrigCtx2DFill && typeof CanvasRenderingContext2D !== "undefined") {
      CanvasRenderingContext2D.prototype.fill = window.__ghOrigCtx2DFill;
    }
    if (window.__ghOrigCtx2DStroke && typeof CanvasRenderingContext2D !== "undefined") {
      CanvasRenderingContext2D.prototype.stroke = window.__ghOrigCtx2DStroke;
    }
    delete window.__ghSnowState;
    window.removeEventListener("pointermove", onArtPointerMove);
    window.removeEventListener("pointerleave", onArtPointerLeave);
    window.removeEventListener("pointerdown", onArtPointerDown, true);
    document.removeEventListener("visibilitychange", onArtVisibility);
    if (sidebarEs) {
      try { sidebarEs.close(); } catch {}
    }
    clearTimeout(tboTimer1);
    clearTimeout(tboTimer2);
    if (titleBarSyncTimer) clearTimeout(titleBarSyncTimer);
    rootThemeObserver.disconnect();
    mo.disconnect();
    if (ro) ro.disconnect();
    if (onBgVisibility) document.removeEventListener("visibilitychange", onBgVisibility);
    window.removeEventListener("resize", scheduleBgFraming);
    document.getElementById(SIDEBAR_ART_ID)?.remove();
    document.getElementById(SIDEBAR_CTRL_ID)?.remove();
    document.getElementById(BG_LAYER_ID)?.remove();
    document.getElementById(SPARKLES_ID)?.remove();
    document.getElementById(FX_VEIL_ID)?.remove();
    document.getElementById(THEME_STYLE_ID)?.remove();
    document.documentElement.style.removeProperty("--gh-bg-dim");
    document.documentElement.style.removeProperty("--gh-bg-blur");
    document.documentElement.style.removeProperty("--gh-bg-scale");
    document.documentElement.style.removeProperty("--gh-bg-w");
    document.documentElement.style.removeProperty("--gh-bg-pos");
    document.documentElement.style.removeProperty("--gh-hole-clip");
    delete document.documentElement.dataset.ghBrowserHole;
    delete document.documentElement.dataset.ghPreset;
    delete document.documentElement.dataset.ghTexture;
    delete document.documentElement.dataset.ghSpecular;
    delete window.__ghScanQuotaNow;
    delete window.__geminiHakimiLoopVersion;
  };

  return "mounted:" + TARGET_VERSION;
})();`;
}

let lastProcScanAt = 0;

async function getCandidatePorts() {
  const ports = new Set();

  for (const portFile of DEVTOOLS_ACTIVE_PORT_FILES) {
    try {
      if (fs.existsSync(portFile)) {
        const lines = fs.readFileSync(portFile, "utf8").trim().split(/\r?\n/);
        const p = Number(lines[0]);
        if (Number.isInteger(p) && p > 0) ports.add(p);
      }
    } catch {}
  }

  // Only spawn ps/lsof/powershell fallback when DevToolsActivePort wasn't found or CDP is currently disconnected
  const now = Date.now();
  if ((ports.size === 0 || !cdpConnected) && now - lastProcScanAt > 6000) {
    lastProcScanAt = now;
    if (IS_MAC) {
      const pids = [];
      try {
        const { stdout } = await execFileAsync("ps", ["-ax", "-o", "pid=,command="]);
        for (const line of stdout.split("\n")) {
          if (!line.includes("/Antigravity.app/")) continue;
          const mPid = line.trim().match(/^(\d+)\s+(.*)$/);
          if (!mPid) continue;
          const pid = mPid[1];
          const cmd = mPid[2];
          const mPort = cmd.match(/--remote-debugging-port=(\d+)/);
          if (mPort) {
            const p = Number(mPort[1]);
            if (p > 0) ports.add(p);
            pids.push(pid);
          }
        }
      } catch {}

      for (const pid of pids) {
        try {
          const { stdout } = await execFileAsync("lsof", ["-nP", "-a", "-p", pid, "-iTCP", "-sTCP:LISTEN"]);
          for (const line of stdout.split("\n")) {
            const m = line.match(/127\.0\.0\.1:(\d+)\s+\(LISTEN\)/);
            if (m) ports.add(Number(m[1]));
          }
        } catch {}
      }
    } else if (IS_WIN) {
      const pids = new Set();
      try {
        const { stdout } = await execFileAsync(
          "powershell.exe",
          [
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            "Get-CimInstance Win32_Process -Filter \"Name='Antigravity.exe'\" | Select-Object ProcessId,CommandLine | ConvertTo-Json -Compress",
          ],
          { windowsHide: true, timeout: 4000 }
        );
        const raw = stdout.trim();
        if (raw) {
          const parsed = JSON.parse(raw);
          const arr = Array.isArray(parsed) ? parsed : [parsed];
          for (const item of arr) {
            const cmd = String(item?.CommandLine || "");
            const mPort = cmd.match(/--remote-debugging-port=(\d+)/);
            if (mPort) {
              const p = Number(mPort[1]);
              if (p > 0) ports.add(p);
              if (item?.ProcessId) pids.add(String(item.ProcessId));
            }
          }
        }
      } catch {}

      if (pids.size > 0) {
        try {
          const { stdout } = await execFileAsync("netstat.exe", ["-ano", "-p", "tcp"], {
            windowsHide: true,
            timeout: 3000,
          });
          for (const line of stdout.split(/\r?\n/)) {
            if (!/LISTENING/i.test(line)) continue;
            const m = line.match(/127\.0\.0\.1:(\d+)\s+\S+\s+LISTENING\s+(\d+)/i);
            if (m && pids.has(m[2])) {
              ports.add(Number(m[1]));
            }
          }
        } catch {}
      }
    } else {
      try {
        const { stdout } = await execFileAsync("ps", ["-ax", "-o", "pid=,args="]);
        for (const line of stdout.split("\n")) {
          if (!/antigravity/i.test(line)) continue;
          const mPort = line.match(/--remote-debugging-port=(\d+)/);
          if (mPort) {
            const p = Number(mPort[1]);
            if (p > 0) ports.add(p);
          }
        }
      } catch {}
    }
  }

  return [...ports];
}

async function listTargets(port) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 1200);
  try {
    const res = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: controller.signal });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function isCandidateWorkbenchTarget(t) {
  if (!t || t.type !== "page" || !t.webSocketDebuggerUrl) return false;
  const title = typeof t.title === "string" ? t.title : "";
  const urlStr = typeof t.url === "string" ? t.url : "";
  if (!urlStr) return false;
  if (title.startsWith("DevTools")) return false;
  if (/^(?:devtools|chrome-extension|chrome|edge|about|data|blob|view-source):/i.test(urlStr)) return false;
  if (urlStr.startsWith(`http://127.0.0.1:${PORT}`) || urlStr.startsWith(`http://localhost:${PORT}`)) return false;
  if (/^(?:vscode-file|file|app):/i.test(urlStr)) return true;
  try {
    const u = new URL(urlStr);
    if (u.protocol !== "https:" && u.protocol !== "http:") return false;
    // Never match external websites (e.g. browser subagent visiting GitHub/Google pages titled "Antigravity")
    if (u.hostname !== "127.0.0.1" && u.hostname !== "localhost") return false;
    return true;
  } catch {
    return false;
  }
}

function findAppTargets(targets) {
  if (!Array.isArray(targets)) return [];
  const pages = targets.filter(isCandidateWorkbenchTarget);
  const direct = pages.filter((t) => typeof t.url === "string" && t.url.startsWith("https://127.0.0.1:"));
  const titled = pages.filter(
    (t) =>
      typeof t.title === "string" &&
      t.title.includes("Antigravity") &&
      !direct.includes(t)
  );
  return [...direct, ...titled];
}

function findMainTarget(targets) {
  return findAppTargets(targets)[0] || null;
}

function cdpSend(wsUrl, requests) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    let nextId = 1;
    let settled = false;
    const pending = new Map();
    const finishReject = (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { ws.close(); } catch {}
      reject(err);
    };
    const timer = setTimeout(() => {
      finishReject(new Error("CDP timeout"));
    }, 4000);

    ws.addEventListener("open", () => {
      try {
        for (const req of requests) {
          const id = nextId++;
          pending.set(id, req.method);
          ws.send(JSON.stringify({ id, method: req.method, params: req.params || {} }));
        }
      } catch (err) {
        finishReject(err);
      }
    });

    const results = [];
    ws.addEventListener("message", (ev) => {
      if (settled) return;
      try {
        const msg = JSON.parse(String(ev.data));
        if (msg.id && pending.has(msg.id)) {
          pending.delete(msg.id);
          results.push(msg);
          if (pending.size === 0) {
            settled = true;
            clearTimeout(timer);
            try { ws.close(); } catch {}
            resolve(results);
          }
        }
      } catch {}
    });

    ws.addEventListener("error", (err) => {
      finishReject(err);
    });

    ws.addEventListener("close", () => {
      if (!settled) {
        finishReject(new Error("CDP socket closed before response"));
      }
    });
  });
}

const registeredVersions = new Map();
const verifiedTargetMap = new Map(); // wsUrl -> { verifiedAt }
const rejectedTargetMap = new Map(); // wsUrl -> rejectedAt
let primaryEmbeddedWsUrl = "";

const WORKBENCH_PROBE_EXPR = `(() => ({
  ver: typeof window.__geminiHakimiLoopVersion === "string" ? window.__geminiHakimiLoopVersion : "",
  ready: Boolean(document.body && document.head),
  isAgy: Boolean(
    window.electronNative ||
    window.__geminiHakimiLoopVersion ||
    document.querySelector('.agy-shell, .agy-inset-shell, .monaco-workbench, [data-agy-theme], [role="navigation"][aria-label="Sidebar"], .surface-composer')
  )
}))()`;

let tickInFlight = false;
async function tick() {
  if (tickInFlight) return;
  tickInFlight = true;
  try {
    const ports = await getCandidatePorts();
    const assetVersion = getAssetVersion();
    const hasBgVideo = currentPrefs.bgMode === "video" && fs.existsSync(BG_VIDEO_PATH);
    let primaryScriptCache = null;
    let secondaryScriptCache = null;
    const getScriptFor = (allowEmb) => {
      if (allowEmb) {
        if (!primaryScriptCache) {
          primaryScriptCache = buildInjectionScript(
            assetVersion,
            hasBgVideo,
            currentPrefs.bgDim,
            currentPrefs.bgEnabled,
            currentPrefs.bgBlur,
            currentPrefs.themePreset,
            currentPrefs.textureEnabled,
            currentPrefs.specularGlow,
            true
          );
        }
        return primaryScriptCache;
      }
      if (!secondaryScriptCache) {
        secondaryScriptCache = buildInjectionScript(
          assetVersion,
          hasBgVideo,
          currentPrefs.bgDim,
          currentPrefs.bgEnabled,
          currentPrefs.bgBlur,
          currentPrefs.themePreset,
          currentPrefs.textureEnabled,
          currentPrefs.specularGlow,
          false
        );
      }
      return secondaryScriptCache;
    };

    const now = Date.now();
    for (const port of ports) {
      const targets = await listTargets(port);
      const appTargets = findAppTargets(targets);
      if (appTargets.length === 0) continue;

      const liveWsSet = new Set(appTargets.map((t) => t.webSocketDebuggerUrl));
      for (const k of registeredVersions.keys()) {
        if (!liveWsSet.has(k)) registeredVersions.delete(k);
      }
      for (const k of verifiedTargetMap.keys()) {
        if (!liveWsSet.has(k)) verifiedTargetMap.delete(k);
      }
      for (const [k, rejAt] of rejectedTargetMap.entries()) {
        if (!liveWsSet.has(k) || now - rejAt > 15000) rejectedTargetMap.delete(k);
      }

      if (USE_EMBEDDED_PET && (!primaryEmbeddedWsUrl || !liveWsSet.has(primaryEmbeddedWsUrl) || rejectedTargetMap.has(primaryEmbeddedWsUrl))) {
        const firstVerified = appTargets.find((t) => verifiedTargetMap.has(t.webSocketDebuggerUrl));
        primaryEmbeddedWsUrl = (firstVerified || appTargets[0])?.webSocketDebuggerUrl || "";
      }

      let anySuccess = false;
      for (let idx = 0; idx < appTargets.length; idx++) {
        const wsUrl = appTargets[idx].webSocketDebuggerUrl;
        if (rejectedTargetMap.has(wsUrl)) continue;

        try {
          // Stage 1: tiny 300-byte read-only probe prevents polluting browser-subagent dev servers & avoids sending 150KB every 3s!
          const probeRes = await cdpSend(wsUrl, [
            {
              method: "Runtime.evaluate",
              params: { expression: WORKBENCH_PROBE_EXPR, returnByValue: true },
            },
          ]);
          const info = probeRes?.[0]?.result?.result?.value;
          if (!info || typeof info !== "object") continue;
          if (!info.isAgy) {
            if (info.ready) {
              rejectedTargetMap.set(wsUrl, now);
              if (wsUrl === primaryEmbeddedWsUrl) primaryEmbeddedWsUrl = "";
            }
            continue;
          }

          verifiedTargetMap.set(wsUrl, { verifiedAt: now });
          if (USE_EMBEDDED_PET && !primaryEmbeddedWsUrl) {
            primaryEmbeddedWsUrl = wsUrl;
          }
          const allowEmb = USE_EMBEDDED_PET && wsUrl === primaryEmbeddedWsUrl;
          const targetKey = `${VERSION}:${assetVersion}:${allowEmb ? "emb" : "nat"}`;

          if (info.ver === targetKey) {
            registeredVersions.set(wsUrl, targetKey);
            anySuccess = true;
            continue;
          }

          // Stage 2: only build & send full theme bundle when unmounted or version/prefs changed
          const script = getScriptFor(allowEmb);
          const res = await cdpSend(wsUrl, [
            {
              method: "Runtime.evaluate",
              params: { expression: script, returnByValue: true },
            },
          ]);
          registeredVersions.set(wsUrl, targetKey);
          anySuccess = true;
          const val = res?.[0]?.result?.result?.value;
          if (val && val !== "already-mounted") {
            console.log(`[loop-companion] Injected into Antigravity CDP (${port}, target #${idx}): ${val}`);
          }
        } catch {
          registeredVersions.delete(wsUrl);
          verifiedTargetMap.delete(wsUrl);
        }
      }
      if (anySuccess) {
        setCdpConnected(true);
        return;
      }
    }
    setCdpConnected(false);
  } finally {
    tickInFlight = false;
  }
}

// --- Fallback Live Task Watcher via Antigravity transcript.jsonl (strictly fallback when CDP is disconnected) ---
let lastWatchedFile = "";
let lastWatchedStepKey = "";
let transcriptWasActive = false;
let transcriptSeeded = false;

function readLastJsonLine(filePath) {
  try {
    const stat = fs.statSync(filePath);
    const size = stat.size;
    if (size === 0) return { stat, entry: null };
    let readLen = Math.min(size, 24576);
    const fd = fs.openSync(filePath, "r");
    try {
      while (true) {
        const buf = Buffer.alloc(readLen);
        fs.readSync(fd, buf, 0, readLen, size - readLen);
        const lines = buf.toString("utf8").split(/\r?\n/);
        let lastNonEmpty = "";
        for (let i = lines.length - 1; i >= 0; i--) {
          const line = lines[i].trim();
          if (line) {
            lastNonEmpty = line;
            break;
          }
        }
        if (!lastNonEmpty) return { stat, entry: null };
        try {
          return { stat, entry: JSON.parse(lastNonEmpty) };
        } catch {
          if (readLen >= size || readLen >= 262144) {
            return { stat, entry: null };
          }
          readLen = Math.min(size, readLen * 2, 262144);
        }
      }
    } finally {
      try { fs.closeSync(fd); } catch {}
    }
  } catch {
    return { stat: null, entry: null };
  }
}

function pollTranscriptTaskState() {
  // When CDP is connected to verified Antigravity workbench window(s), DOM watcher is authoritative
  if (cdpConnected && verifiedTargetMap.size > 0) return;
  if (Date.now() - lastDomWorkAt < 12000) return;
  if (!fs.existsSync(BRAIN_DIR)) return;

  let newestFile = "";
  let newestMtime = 0;
  try {
    const dirs = fs.readdirSync(BRAIN_DIR);
    for (const d of dirs) {
      const tp = path.join(BRAIN_DIR, d, ".system_generated/logs/transcript.jsonl");
      try {
        const st = fs.statSync(tp);
        if (st.mtimeMs > newestMtime) {
          newestMtime = st.mtimeMs;
          newestFile = tp;
        }
      } catch {}
    }
  } catch {
    return;
  }

  if (!newestFile) return;
  const { entry } = readLastJsonLine(newestFile);
  const stepKey = entry ? `${newestFile}:${entry.step_index ?? ""}:${entry.status ?? ""}:${entry.type ?? ""}` : "";

  if (!transcriptSeeded) {
    transcriptSeeded = true;
    lastWatchedFile = newestFile;
    lastWatchedStepKey = stepKey;
    return;
  }

  const ageMs = Date.now() - newestMtime;
  if (ageMs > 25000) {
    transcriptWasActive = false;
    setWorkState("idle", "transcript");
    return;
  }
  if (!entry) return;

  const isNewStep = stepKey !== lastWatchedStepKey;
  if (newestFile !== lastWatchedFile) {
    lastWatchedFile = newestFile;
  }

  const type = String(entry.type || "");
  const status = String(entry.status || "");
  const toolCalls = Array.isArray(entry.tool_calls) ? entry.tool_calls : [];

  if (type === "USER_INPUT") {
    if (ageMs < 15000) {
      transcriptWasActive = true;
      setWorkState("think", "transcript");
    }
  } else if (type === "PLANNER_RESPONSE") {
    const hasAsk = toolCalls.some((t) => String(t?.name || "").includes("ask_question"));
    if (status === "RUNNING") {
      transcriptWasActive = true;
      setWorkState(hasAsk ? "wait" : toolCalls.length > 0 ? "tool" : "think", "transcript");
    } else if (hasAsk && transcriptWasActive && ageMs < 25000) {
      setWorkState("wait", "transcript");
    } else if (toolCalls.length > 0 && (isNewStep || transcriptWasActive) && ageMs < 8000) {
      transcriptWasActive = true;
      setWorkState("tool", "transcript");
    } else if (status === "DONE") {
      if (isNewStep && transcriptWasActive && ageMs < 12000) {
        transcriptWasActive = false;
        setWorkState("success", "transcript");
      } else if (ageMs > 6000) {
        transcriptWasActive = false;
        setWorkState("idle", "transcript");
      }
    }
  } else if (type === "GENERIC") {
    if ((status === "ERROR" || status === "INVALID") && isNewStep && transcriptWasActive && ageMs < 12000) {
      transcriptWasActive = false;
      setWorkState("error", "transcript");
    } else if (status === "RUNNING") {
      transcriptWasActive = true;
      setWorkState("tool", "transcript");
    } else if (status === "DONE" && transcriptWasActive && ageMs < 8000) {
      setWorkState("think", "transcript");
    } else if (ageMs > 8000) {
      transcriptWasActive = false;
      setWorkState("idle", "transcript");
    }
  }

  lastWatchedStepKey = stepKey;
}

createHttpServer();
if (!USE_EMBEDDED_PET && IS_WIN && currentPrefs.petVisible) {
  ensureFloatingPetRunning().catch(() => {});
}
setInterval(() => {
  tick().catch(() => {});
}, 3000);
tick().catch(() => {});
setInterval(() => {
  try { pollTranscriptTaskState(); } catch {}
}, 800);
try { pollTranscriptTaskState(); } catch {}
// Automatic GitHub update check 12s after startup and every 4 hours
setTimeout(() => {
  checkForUpdates({ manual: false }).catch(() => {});
}, 12000);
setInterval(() => {
  checkForUpdates({ manual: false }).catch(() => {});
}, 4 * 60 * 60 * 1000);
