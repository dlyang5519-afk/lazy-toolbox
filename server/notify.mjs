import { spawn } from 'node:child_process';

function escapeXml(str = '') {
  return String(str)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

function escapePsSingleQuoted(str = '') {
  return String(str).replaceAll("'", "''");
}

/**
 * Triggers a native Windows 10/11 toast notification via PowerShell WinRT API,
 * falling back to NotifyIcon balloon tip if toast registration is unavailable.
 */
export function sendWindowsToast(title, body) {
  if (process.platform !== 'win32') return;

  const safeTitle = escapePsSingleQuoted(title || '懒人工具箱');
  const safeBody = escapePsSingleQuoted(body || '');
  const xmlTitle = escapePsSingleQuoted(escapeXml(title || '懒人工具箱'));
  const xmlBody = escapePsSingleQuoted(escapeXml(body || ''));

  const psScript = `
$ErrorActionPreference = 'Stop'
try {
  [Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null
  [Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] | Out-Null
  $template = @"
<toast duration="short">
  <visual>
    <binding template="ToastGeneric">
      <text>${xmlTitle}</text>
      <text>${xmlBody}</text>
    </binding>
  </visual>
  <audio src="ms-winsoundevent:Notification.Reminder" />
</toast>
"@
  $xml = New-Object Windows.Data.Xml.Dom.XmlDocument
  $xml.LoadXml($template)
  $toast = [Windows.UI.Notifications.ToastNotification]::new($xml)
  $appId = '{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe'
  [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($appId).Show($toast)
} catch {
  try {
    Add-Type -AssemblyName System.Windows.Forms
    Add-Type -AssemblyName System.Drawing
    $n = New-Object System.Windows.Forms.NotifyIcon
    $n.Icon = [System.Drawing.SystemIcons]::Information
    $n.BalloonTipTitle = '${safeTitle}'
    $n.BalloonTipText = '${safeBody}'
    $n.Visible = $true
    $n.ShowBalloonTip(6000)
    Start-Sleep -Seconds 6
    $n.Dispose()
  } catch { }
}
`.trim();

  try {
    const child = spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', psScript],
      {
        stdio: 'ignore',
        windowsHide: true,
        detached: true,
      }
    );
    child.on('error', (err) => {
      console.warn('[notify] Windows toast spawn failed:', err.message);
    });
    child.unref();
  } catch (err) {
    console.warn('[notify] Windows toast failed:', err.message);
  }
}

/**
 * Optional mobile background push helper (Bark for iOS / ntfy for Android).
 */
export async function sendExternalPush(settings, title, body) {
  const rawUrl = (settings?.pushUrl || '').trim();
  if (!rawUrl) return { ok: false, skipped: true };

  let parsedUrl;
  try {
    parsedUrl = new URL(rawUrl);
  } catch {
    return { ok: false, error: '推送地址不是合法的 URL' };
  }

  const pushType = settings?.pushType || 'auto';
  const isBark =
    pushType === 'bark' ||
    (pushType === 'auto' &&
      (parsedUrl.hostname.includes('day.app') || parsedUrl.pathname.endsWith('/push')));

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6000);

  try {
    if (isBark) {
      let targetUrl = rawUrl.replace(/\/+$/, '');
      if (!targetUrl.endsWith('/push')) {
        // Bark URL format: https://api.day.app/<key>
        const encodedTitle = encodeURIComponent(title || '懒人工具箱');
        const encodedBody = encodeURIComponent(body || '提醒时间到了');
        targetUrl = `${targetUrl}/${encodedTitle}/${encodedBody}?group=LazyBox`;
        const resp = await fetch(targetUrl, { signal: controller.signal });
        return { ok: resp.ok, status: resp.status, channel: 'bark' };
      }
      const resp = await fetch(targetUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
        body: JSON.stringify({ title, body, group: 'LazyBox' }),
        signal: controller.signal,
      });
      return { ok: resp.ok, status: resp.status, channel: 'bark' };
    }

    // Default to ntfy / generic HTTP POST
    const resp = await fetch(rawUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'text/plain; charset=utf-8',
        Title: encodeURIComponent(title || '懒人工具箱'),
        Priority: 'high',
        Tags: 'bell',
      },
      body: body || '提醒时间到了',
      signal: controller.signal,
    });
    return { ok: resp.ok, status: resp.status, channel: 'ntfy' };
  } catch (err) {
    return { ok: false, error: err?.message || '推送请求失败' };
  } finally {
    clearTimeout(timer);
  }
}
