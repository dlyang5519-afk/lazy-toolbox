import fs from 'node:fs';
import path from 'node:path';
import { getDataDir, ensureDirs, writeJsonAtomic } from './store.mjs';

const CACHE_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours

let cacheTimer;
let memoryCache = null;
let loadedCachePath = null;

function getCachePath() {
  return path.join(getDataDir(), 'github-cache.json');
}

function readCache() {
  const cachePath = getCachePath();
  if (memoryCache && loadedCachePath === cachePath) return memoryCache;
  ensureDirs();
  loadedCachePath = cachePath;
  if (!fs.existsSync(cachePath)) {
    memoryCache = {};
    return memoryCache;
  }
  try {
    memoryCache = JSON.parse(fs.readFileSync(cachePath, 'utf8')) || {};
    return memoryCache;
  } catch {
    memoryCache = {};
    return memoryCache;
  }
}

function setCacheEntry(key, entry) {
  const cache = readCache();
  cache[key] = entry;
  if (cacheTimer) return;
  const file = getCachePath();
  cacheTimer = setTimeout(() => {
    cacheTimer = null;
    try { writeJsonAtomic(file, cache); }
    catch (err) { console.warn('[github] cache write failed:', err.code); }
  }, 200);
}

const IGNORE_ASSET_PATTERN =
  /(\.sha256|\.sha512|\.minisig|\.sig|\.asc|\.pdb|\.blockmap|\.md|\.txt|\.zsync|\.deb|\.rpm|\.appimage|\.dmg|symbols|grouppolicy|third_party)/i;

function pickAssets(assets = []) {
  const valid = assets.filter(
    (a) => a?.name && a?.browser_download_url && !IGNORE_ASSET_PATTERN.test(a.name)
  );

  // Pick best Windows x64 installer or portable archive
  const winCandidates = valid.filter((a) => {
    const n = a.name.toLowerCase();
    if (n.endsWith('.apk') || n.includes('android') || n.includes('linux') || n.includes('macos') || n.includes('darwin') || n.includes('-mac')) {
      return false;
    }
    if (n.includes('arm64') || n.includes('arm32') || n.includes('aarch64') || n.includes('arm-64')) {
      return false;
    }
    if (n.includes('cli-') || n.includes('-cli')) return false;
    if (n.startsWith('addon-')) return false;
    return n.endsWith('.exe') || n.endsWith('.msi') || n.endsWith('.zip');
  });

  const scoreWin = (name) => {
    const n = name.toLowerCase();
    let score = 0;
    if (n.endsWith('.exe')) score += 100;
    else if (n.endsWith('.msi')) score += 85;
    else if (n.endsWith('.zip')) score += 60;

    if (n.includes('x64') || n.includes('x86_64') || n.includes('x86-64') || n.includes('win64')) {
      score += 30;
    }
    if (n.includes('win')) score += 15;
    if (n.includes('usersetup')) score += 20;
    else if (n.includes('setup') || n.includes('install')) score += 12;
    // Prefer versioned file names over unversioned aliases like arke.exe when both exist
    if (/\d+\.\d+/.test(n)) score += 8;
    // Penalize generic source/archive names
    if (n.includes('tar.')) score -= 100;
    return score;
  };

  winCandidates.sort((a, b) => scoreWin(b.name) - scoreWin(a.name));
  const bestWin = winCandidates[0]
    ? {
        name: winCandidates[0].name,
        url: winCandidates[0].browser_download_url,
        size: winCandidates[0].size || 0,
      }
    : null;

  // Pick best Android APK asset if any
  const apkCandidates = valid.filter((a) => a.name.toLowerCase().endsWith('.apk'));
  const scoreApk = (name) => {
    const n = name.toLowerCase();
    let score = 0;
    if (n.includes('arm64')) score += 50;
    else if (n.includes('universal')) score += 40;
    else if (n.includes('arm32') || n.includes('armeabi')) score += 15;
    if (n.includes('google-play') || n.includes('fdroid')) score -= 15;
    return score;
  };
  apkCandidates.sort((a, b) => scoreApk(b.name) - scoreApk(a.name));
  const bestApk = apkCandidates[0]
    ? {
        name: apkCandidates[0].name,
        url: apkCandidates[0].browser_download_url,
        size: apkCandidates[0].size || 0,
      }
    : null;

  return { winAsset: bestWin, apkAsset: bestApk };
}

async function fetchJson(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 9000);
  try {
    const resp = await fetch(url, {
      headers: {
        'User-Agent': 'LazyBox/1.0',
        Accept: 'application/vnd.github+json',
      },
      signal: controller.signal,
    });
    if (!resp.ok) {
      const err = new Error(`GitHub HTTP ${resp.status}`);
      err.status = resp.status;
      throw err;
    }
    return await resp.json();
  } finally {
    clearTimeout(timer);
  }
}

export async function getRepoRelease(repo, { force = false } = {}) {
  const normalizedRepo = String(repo || '').trim().replace(/^https?:\/\/github\.com\//i, '').replace(/\/+$/, '').replace(/\.git$/i, '');
  if (!/^[^/]+\/[^/]+$/.test(normalizedRepo)) {
    return {
      repo: normalizedRepo,
      error: '仓库格式不正确，请使用 owner/repo',
      winAsset: null,
      apkAsset: null,
    };
  }

  const cache = readCache();
  const hit = cache[normalizedRepo];
  const now = Date.now();
  if (!force && hit && hit.fetchedAt && now - hit.fetchedAt < CACHE_TTL_MS && !hit.error) {
    return hit;
  }

  try {
    let release;
    try {
      release = await fetchJson(`https://api.github.com/repos/${normalizedRepo}/releases/latest`);
    } catch (err) {
      if (err.status === 404) {
        const list = await fetchJson(`https://api.github.com/repos/${normalizedRepo}/releases?per_page=1`);
        release = Array.isArray(list) ? list[0] : null;
      } else {
        throw err;
      }
    }

    if (!release) {
      const entry = {
        repo: normalizedRepo,
        tagName: null,
        publishedAt: null,
        htmlUrl: `https://github.com/${normalizedRepo}/releases`,
        winAsset: null,
        apkAsset: null,
        allAssetsCount: 0,
        fetchedAt: now,
      };
      setCacheEntry(normalizedRepo, entry);
      return entry;
    }

    const { winAsset, apkAsset } = pickAssets(release.assets || []);
    const entry = {
      repo: normalizedRepo,
      tagName: release.tag_name || release.name || null,
      publishedAt: release.published_at || null,
      htmlUrl: release.html_url || `https://github.com/${normalizedRepo}/releases`,
      winAsset,
      apkAsset,
      allAssetsCount: Array.isArray(release.assets) ? release.assets.length : 0,
      fetchedAt: now,
    };
    setCacheEntry(normalizedRepo, entry);
    return entry;
  } catch (err) {
    // Serve stale cache if network temporarily fails
    if (hit && hit.tagName) {
      return {
        ...hit,
        stale: true,
        error: err?.message || '刷新失败，展示缓存版本',
      };
    }
    return {
      repo: normalizedRepo,
      tagName: null,
      publishedAt: null,
      htmlUrl: `https://github.com/${normalizedRepo}/releases`,
      winAsset: null,
      apkAsset: null,
      allAssetsCount: 0,
      fetchedAt: now,
      error: err?.message || '获取 GitHub 版本信息失败',
    };
  }
}

export function getCachedReleasesSnapshot(softwareList) {
  const cache = readCache();
  return softwareList.map((item) => {
    if (item.type !== 'github' || !item.repo) return { ...item, release: null };
    return { ...item, release: cache[item.repo] || null };
  });
}

export async function resolveSoftwareList(softwareList, { force = false } = {}) {
  const results = await Promise.all(
    softwareList.map(async (item) => {
      if (item.type !== 'github' || !item.repo) {
        return { ...item, release: null };
      }
      const release = await getRepoRelease(item.repo, { force });
      return { ...item, release };
    })
  );
  return results;
}
