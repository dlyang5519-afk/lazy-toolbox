import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const workspaceRoot = path.resolve(root, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const version = pkg.version || '1.0.0';
const outDir = path.join(workspaceRoot, 'outputs', `懒人工具箱-Windows-${version}`);

function findElectronDist() {
  const candidates = [
    path.join(root, 'node_modules', 'electron', 'dist'),
    path.join(workspaceRoot, 'sick-pear', 'node_modules', 'electron', 'dist'),
    path.join(workspaceRoot, 'vault-box', 'node_modules', 'electron', 'dist'),
  ];
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, 'electron.exe'))) {
      return dir;
    }
  }
  throw new Error('未找到可用的 Electron 运行时目录 (electron.exe)');
}

function copyDir(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dst, entry.name);
    if (entry.isDirectory()) {
      copyDir(s, d);
    } else {
      fs.copyFileSync(s, d);
    }
  }
}

/**
 * Copies only backend production dependencies (express, multer, qrcode + transitive deps)
 * so the packaged portable desktop app stays lean without bundling Vite/React/Tailwind dev tools.
 */
function copyRuntimeDeps(srcNodeModules, dstNodeModules, rootDepNames) {
  const visited = new Set();
  const queue = [...rootDepNames];

  while (queue.length > 0) {
    const depName = queue.shift();
    if (!depName || visited.has(depName)) continue;
    visited.add(depName);

    const srcPkgDir = path.join(srcNodeModules, depName);
    if (!fs.existsSync(srcPkgDir)) continue;
    const dstPkgDir = path.join(dstNodeModules, depName);
    copyDir(srcPkgDir, dstPkgDir);

    const pkgJsonPath = path.join(srcPkgDir, 'package.json');
    if (!fs.existsSync(pkgJsonPath)) continue;
    try {
      const meta = JSON.parse(fs.readFileSync(pkgJsonPath, 'utf8'));
      const subDeps = {
        ...(meta.dependencies || {}),
        ...(meta.optionalDependencies || {}),
      };
      for (const subName of Object.keys(subDeps)) {
        if (!visited.has(subName)) {
          queue.push(subName);
        }
      }
    } catch {
      // ignore malformed package.json
    }
  }
  return visited.size;
}

function psSingleQuote(value) {
  return `'${String(value).replace(/'/g, "''")}'`;
}

console.log('[1/5] 生成应用图标...');
if (!fs.existsSync(path.join(root, 'assets', 'icon.ico'))) {
  execFileSync(
    'powershell.exe',
    ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(root, 'scripts', 'make-icons.ps1')],
    { stdio: 'inherit' }
  );
}

console.log('[2/5] 构建前端界面...');
execSync('npm.cmd run build', { cwd: root, stdio: 'inherit' });

console.log('[3/5] 准备独立便携 Windows 目录...');
const electronDist = findElectronDist();
const outputsRoot = path.join(workspaceRoot, 'outputs');
function findExistingDataDir() {
  const current = path.join(outDir, 'data');
  if (fs.existsSync(current)) return current;
  try {
    const candidates = fs
      .readdirSync(outputsRoot, { withFileTypes: true })
      .filter((d) => d.isDirectory() && d.name.startsWith('懒人工具箱-Windows-'))
      .map((d) => path.join(outputsRoot, d.name, 'data'))
      .filter((p) => fs.existsSync(p) && fs.existsSync(path.join(p, 'db.json')))
      .map((p) => ({ p, mtime: fs.statSync(path.join(p, 'db.json')).mtimeMs }))
      .sort((a, b) => b.mtime - a.mtime);
    if (candidates[0]?.p) {
      console.log(`   将从旧版本迁移用户数据：${candidates[0].p}`);
      return candidates[0].p;
    }
  } catch {
    // ignore
  }
  return null;
}

const existingDataBackup = findExistingDataDir();
let preservedDataDir = null;
if (existingDataBackup && fs.existsSync(existingDataBackup)) {
  preservedDataDir = path.join(outputsRoot, `.lazybox-data-bak-${Date.now()}`);
  copyDir(existingDataBackup, preservedDataDir);
}

if (fs.existsSync(outDir)) {
  fs.rmSync(outDir, { recursive: true, force: true });
}
copyDir(electronDist, outDir);

const rawExe = path.join(outDir, 'electron.exe');
const brandedExe = path.join(outDir, '懒人工具箱.exe');
if (fs.existsSync(rawExe)) {
  fs.renameSync(rawExe, brandedExe);
}

const srcIco = path.join(root, 'assets', 'icon.ico');
if (fs.existsSync(srcIco)) {
  fs.copyFileSync(srcIco, path.join(outDir, '懒人工具箱.ico'));
}

console.log('[4/5] 写入桌面应用资源与精简运行依赖...');
const appDir = path.join(outDir, 'resources', 'app');
fs.mkdirSync(appDir, { recursive: true });

const defaultAsar = path.join(outDir, 'resources', 'default_app.asar');
if (fs.existsSync(defaultAsar)) {
  fs.rmSync(defaultAsar, { force: true });
}

copyDir(path.join(root, 'dist'), path.join(appDir, 'dist'));
copyDir(path.join(root, 'server'), path.join(appDir, 'server'));
copyDir(path.join(root, 'electron'), path.join(appDir, 'electron'));
copyDir(path.join(root, 'assets'), path.join(appDir, 'assets'));

const copiedCount = copyRuntimeDeps(
  path.join(root, 'node_modules'),
  path.join(appDir, 'node_modules'),
  ['express', 'multer', 'qrcode', 'bonjour-service', 'pinyin-pro', 'koffi']
);
console.log(`   已精简打包 ${copiedCount} 个后端运行时依赖`);

// Bundle companion Android APK if already built
const apkSrc = path.join(workspaceRoot, 'outputs', `懒人工具箱-Android-${version}`, '懒人工具箱.apk');
if (fs.existsSync(apkSrc)) {
  const dlDir = path.join(appDir, 'downloads');
  fs.mkdirSync(dlDir, { recursive: true });
  fs.copyFileSync(apkSrc, path.join(dlDir, 'lazy-toolbox.apk'));
  console.log('   已内置安卓离线安装包 (downloads/lazy-toolbox.apk)');
}

// Seed or restore portable data folder
const targetDataDir = path.join(outDir, 'data');
if (preservedDataDir && fs.existsSync(preservedDataDir)) {
  copyDir(preservedDataDir, targetDataDir);
  fs.rmSync(preservedDataDir, { recursive: true, force: true });
} else if (fs.existsSync(path.join(root, 'data'))) {
  fs.mkdirSync(targetDataDir, { recursive: true });
  for (const name of ['db.json', 'github-cache.json']) {
    const src = path.join(root, 'data', name);
    if (fs.existsSync(src)) fs.copyFileSync(src, path.join(targetDataDir, name));
  }
  const srcUploads = path.join(root, 'data', 'uploads');
  if (fs.existsSync(srcUploads)) {
    copyDir(srcUploads, path.join(targetDataDir, 'uploads'));
  }
}

const minimalPkg = {
  name: 'lazy-toolbox',
  productName: '懒人工具箱',
  version,
  type: 'module',
  main: 'electron/main.cjs',
};
fs.writeFileSync(path.join(appDir, 'package.json'), JSON.stringify(minimalPkg, null, 2), 'utf8');

console.log('[5/5] 更新桌面与工作区快捷方式...');
// Remove legacy .bat launcher (hidden encoded PowerShell triggered AV false positives)
const rootBatPath = path.join(workspaceRoot, '启动懒人工具箱.bat');
if (fs.existsSync(rootBatPath)) {
  fs.rmSync(rootBatPath, { force: true });
}

const icoLocation = fs.existsSync(path.join(outDir, '懒人工具箱.ico'))
  ? `${path.join(outDir, '懒人工具箱.ico')},0`
  : `${brandedExe},0`;

const shortcutOutput = execFileSync(
  'powershell.exe',
  [
    '-NoProfile',
    '-ExecutionPolicy',
    'Bypass',
    '-File',
    path.join(root, 'scripts', 'create-shortcuts.ps1'),
    '-TargetExe',
    brandedExe,
    '-WorkingDir',
    outDir,
    '-IconLocation',
    icoLocation,
    '-Description',
    `懒人工具箱 v${version}`,
    '-WorkspaceRoot',
    workspaceRoot,
  ],
  { encoding: 'utf8' }
).trim();

console.log(`\n✅ Windows 独立桌面软件打包完成！`);
console.log(`   输出目录：${outDir}`);
console.log(`   主程序：${brandedExe}`);
for (const line of shortcutOutput.split(/\r?\n/).filter(Boolean)) {
  console.log(`   快捷方式：${line}`);
}
