import { useEffect, useState } from 'react';
import { Check, Copy, Download, Radar, RefreshCw, Smartphone, Wifi, WifiOff, X } from 'lucide-react';
import type { ApkInfo, ConnectionStatus, NetworkSnapshot } from '../types';
import { androidBridge } from '../lib/androidBridge';
import { copyToClipboard, formatBytes } from '../lib/format';
import { isAndroidShell } from '../lib/offlineStore';

interface LanConnectModalProps {
  open: boolean;
  network: NetworkSnapshot | null;
  apkInfo: ApkInfo | null;
  connectionStatus: ConnectionStatus;
  pcOrigin: string;
  onSelectIp: (ip: string) => void;
  onRefresh: () => void;
  onSavePcOrigin: (url: string) => Promise<void>;
  onClose: () => void;
}

export function LanConnectModal({
  open,
  network,
  apkInfo,
  connectionStatus,
  pcOrigin,
  onSelectIp,
  onRefresh,
  onSavePcOrigin,
  onClose,
}: LanConnectModalProps) {
  const [copied, setCopied] = useState(false);
  const [originDraft, setOriginDraft] = useState(pcOrigin);
  const [connecting, setConnecting] = useState(false);
  const [discovering, setDiscovering] = useState(false);
  const androidMode = isAndroidShell();

  useEffect(() => {
    setOriginDraft(pcOrigin);
  }, [pcOrigin, open]);

  if (!open) return null;

  const handleCopy = async () => {
    if (!network?.selectedUrl) return;
    const ok = await copyToClipboard(network.selectedUrl);
    if (ok) {
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    }
  };

  const handleReconnect = async (e: React.FormEvent) => {
    e.preventDefault();
    setConnecting(true);
    try {
      await onSavePcOrigin(originDraft);
    } finally {
      setConnecting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/35 backdrop-blur-[2px]"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={androidMode ? '连接电脑同步' : '手机连接'}
        className="w-full max-w-[410px] fluent-card p-5 animate-soft-in"
        style={{ boxShadow: 'var(--shadow-modal)' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between mb-4">
          <div className="flex items-center gap-2">
            <Smartphone size={18} style={{ color: 'var(--accent)' }} />
            <h2 className="text-[16px] font-semibold" style={{ color: 'var(--text-primary)' }}>
              {androidMode ? '连接家里电脑' : '手机连接与安装'}
            </h2>
          </div>
          <div className="flex items-center gap-1">
            {!androidMode && (
              <button
                type="button"
                onClick={onRefresh}
                className="fluent-btn fluent-btn-ghost w-8 h-8"
                title="刷新局域网地址"
                aria-label="刷新局域网地址"
              >
                <RefreshCw size={15} />
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="fluent-btn fluent-btn-ghost w-8 h-8"
              aria-label="关闭"
            >
              <X size={16} />
            </button>
          </div>
        </div>

        {androidMode ? (
          <form onSubmit={handleReconnect} className="space-y-4">
            <div
              className="p-3.5 rounded-xl flex items-center gap-3"
              style={{
                backgroundColor:
                  connectionStatus === 'online' ? 'var(--success-soft)' : 'var(--bg-subtle)',
              }}
            >
              {connectionStatus === 'online' ? (
                <Wifi size={18} style={{ color: 'var(--success)' }} />
              ) : (
                <WifiOff size={18} style={{ color: 'var(--text-muted)' }} />
              )}
              <div className="text-[13px]" style={{ color: 'var(--text-primary)' }}>
                {connectionStatus === 'online'
                  ? '已连上电脑，剪贴板与打卡实时同步'
                  : '当前为离线独立模式（提醒、压图照常可用）'}
              </div>
            </div>

            <div>
              <label
                htmlFor="pc-origin-input"
                className="block text-[12.5px] font-medium mb-1.5"
                style={{ color: 'var(--text-secondary)' }}
              >
                电脑局域网地址
              </label>
              <input
                id="pc-origin-input"
                type="text"
                value={originDraft}
                onChange={(e) => setOriginDraft(e.target.value)}
                placeholder="例如：http://192.168.1.100:3838"
                className="fluent-input w-full h-10 px-3 text-[13.5px] tabular-nums"
              />
              <div className="text-[11.5px] mt-1.5 leading-relaxed" style={{ color: 'var(--text-muted)' }}>
                电脑端打开「懒人工具箱」并连同一个家里 Wi-Fi 后，点下面按钮即可同步剪贴板与打卡记录。
              </div>
            </div>

            <button
              type="submit"
              disabled={connecting}
              className="fluent-btn fluent-btn-primary w-full h-10 text-[13.5px]"
            >
              <RefreshCw size={15} className={connecting ? 'animate-spin' : ''} />
              {connecting ? '正在连接…' : '保存并立即重连'}
            </button>

            {androidBridge.isAvailable() && (
              <button
                type="button"
                disabled={discovering}
                onClick={async () => {
                  setDiscovering(true);
                  try {
                    const res = await androidBridge.discoverPc(4000);
                    if (res.found && res.url) {
                      setOriginDraft(res.url);
                      await onSavePcOrigin(res.url);
                    }
                  } finally {
                    setDiscovering(false);
                  }
                }}
                className="fluent-btn fluent-btn-secondary w-full h-10 text-[13.5px]"
              >
                <Radar size={15} className={discovering ? 'animate-spin' : ''} />
                {discovering ? '正在搜索局域网电脑…' : '自动搜索局域网电脑'}
              </button>
            )}
          </form>
        ) : (
          <div className="flex flex-col items-center">
            <div className="p-3 rounded-2xl bg-white border border-black/10">
              {network?.qrDataUrl ? (
                <img
                  src={network.qrDataUrl}
                  alt="局域网访问二维码"
                  className="w-[196px] h-[196px] block"
                />
              ) : (
                <div className="w-[196px] h-[196px] flex items-center justify-center text-[13px] text-slate-500">
                  二维码生成中…
                </div>
              )}
            </div>

            <div className="w-full mt-4 flex items-center gap-2">
              <code
                className="flex-1 h-9 px-3 rounded-lg text-[13px] flex items-center truncate tabular-nums border"
                style={{
                  backgroundColor: 'var(--bg-subtle)',
                  borderColor: 'var(--border-hairline)',
                  color: 'var(--text-primary)',
                }}
              >
                {network?.selectedUrl || '检测中…'}
              </code>
              <button
                type="button"
                onClick={handleCopy}
                className="fluent-btn fluent-btn-secondary h-9 px-3 text-[13px] shrink-0"
              >
                {copied ? <Check size={14} style={{ color: 'var(--success)' }} /> : <Copy size={14} />}
                {copied ? '已复制' : '复制'}
              </button>
            </div>

            {network && network.addresses.length > 1 && (
              <div className="w-full mt-3">
                <div className="text-[11.5px] mb-1.5" style={{ color: 'var(--text-muted)' }}>
                  有多个网卡地址，扫不通时可切换：
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {network.addresses.map((addr) => {
                    const active = addr.ip === network.selectedIp;
                    return (
                      <button
                        key={addr.ip}
                        type="button"
                        onClick={() => onSelectIp(addr.ip)}
                        className="px-2.5 py-1 rounded-md text-[12px] tabular-nums cursor-pointer border transition-colors"
                        style={{
                          backgroundColor: active ? 'var(--accent-soft)' : 'var(--bg-subtle)',
                          borderColor: active ? 'var(--accent)' : 'var(--border-hairline)',
                          color: active ? 'var(--accent)' : 'var(--text-secondary)',
                        }}
                      >
                        {addr.ip}
                        {addr.isLikelyVirtual ? ' (虚拟)' : ''}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {apkInfo?.available && (
              <a
                href={apkInfo.downloadPath}
                download="懒人工具箱.apk"
                className="fluent-btn fluent-btn-primary w-full h-10 mt-4 text-[13.5px] no-underline"
              >
                <Download size={15} />
                下载安卓离线版 APK
                {apkInfo.size > 0 && (
                  <span className="opacity-80 text-[12px] tabular-nums">
                    （{formatBytes(apkInfo.size)}）
                  </span>
                )}
              </a>
            )}

            <div
              className="w-full mt-3 p-2.5 rounded-xl text-[12px] text-center"
              style={{
                backgroundColor: 'var(--bg-subtle)',
                color: 'var(--text-secondary)',
              }}
            >
              {apkInfo?.available
                ? '扫码下载安卓版可离线独立使用；苹果扫码添加到主屏幕。'
                : '同一 Wi-Fi 扫码打开，添加到主屏幕即可。'}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
