import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const app = fileURLToPath(new URL('../android-app/android/app/src/main/java/cn/lazytoolbox/app/', import.meta.url))
const tools = 'D:/AI/AndroidToolchain'
const jdkDir = path.join(tools, 'jdk21')
const java = process.env.JAVA_HOME || (fs.existsSync(jdkDir) && path.join(jdkDir, fs.readdirSync(jdkDir)[0]))
const sdk = process.env.ANDROID_HOME || path.join(tools, 'sdk')
const jar = path.join(sdk, 'platforms/android-35/android.jar')
const fixture = fileURLToPath(new URL('./android/ResidentTest.java', import.meta.url))

test('Android service lifecycle flags are visible to the event and upload workers', () => {
  const source = fs.readFileSync(path.join(app, 'ClipboardSyncService.java'), 'utf8')
  for (const flag of ['boolean stopped', 'boolean sseConnected', 'String screenshotSession']) {
    assert.ok(source.includes('volatile ' + flag + ';'), flag)
  }
})

test('Android resident service – JVM fault injection, backpressure and race tests', t => {
  if (!java || !fs.existsSync(jar)) return t.skip('Requires JDK 21 and Android SDK 35')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lazybox-jvm-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const run = (tool, args) => {
    const p = spawnSync(path.join(java, 'bin', tool), args, {
      cwd: dir, encoding: 'utf8', windowsHide: true, timeout: 45_000,
    })
    assert.equal(p.status, 0, [p.stdout, p.stderr, p.error].filter(Boolean).join('\n'))
    return p.stdout.trim()
  }
  const sources = ['PcHttpHelper', 'LazyPrefs', 'CacheFiles', 'PcEventStream', 'ScreenshotBatch', 'SyncQueue', 'AlarmIdentity', 'WaterPlan', 'MediaInbox']
  run('javac', ['-encoding', 'UTF-8', '-cp', jar, '-d', dir, fixture, ...sources.map(n => path.join(app, n + '.java'))])
  t.diagnostic(run('java', ['-Xmx64m', '-ea', '-cp', [dir, jar].join(path.delimiter), 'cn.lazytoolbox.app.ResidentTest']))
})
