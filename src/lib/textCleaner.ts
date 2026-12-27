const TRACKING_PARAMS = new Set([
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'utm_term',
  'utm_content',
  'utm_id',
  'spm',
  'spm_id_from',
  'vd_source',
  'share_source',
  'share_medium',
  'share_plat',
  'share_tag',
  'share_session_id',
  'share_from',
  'from',
  'from_source',
  'from_spmid',
  'is_story_h5',
  'buvid',
  'buvid3',
  'buvid4',
  'bbid',
  'ts',
  'fbclid',
  'gclid',
  'igshid',
  'xsec_token',
  'xsec_source',
  'apptime',
  'app_version',
  'u_code',
  'iid',
  'did',
  'mid',
  'msource',
  'unique_k',
  'plat_id',
  'seid',
  'pvid',
  'scm',
  'suid',
  'utparam',
  'price',
  'tk',
]);

function stripTrackingFromUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    for (const key of Array.from(parsed.searchParams.keys())) {
      const lower = key.toLowerCase();
      if (TRACKING_PARAMS.has(lower) || lower.startsWith('utm_') || lower.startsWith('spm_')) {
        parsed.searchParams.delete(key);
      }
    }
    const clean = parsed.toString();
    return clean.endsWith('?') ? clean.slice(0, -1) : clean;
  } catch {
    return rawUrl;
  }
}

const URL_REGEX = /https?:\/\/[^\s<>"{}|\\^`[\]，。！？；：“”‘’（）【】]+/gi;

export interface CleanResult {
  text: string;
  changed: boolean;
  mode: 'link' | 'paragraph' | 'none';
}

/**
 * Smart cleaner tailored for Chinese daily clipboard pain points:
 * 1. Bilibili / Taobao / Douyin / Xiaohongshu noisy share blocks -> pure clean URL
 * 2. Tracking parameters on normal URLs -> stripped clean URL
 * 3. PDF broken line breaks & redundant spaces -> clean readable paragraphs
 */
export function smartCleanText(raw: string): CleanResult {
  const input = raw.trim();
  if (!input) return { text: raw, changed: false, mode: 'none' };

  const urls = input.match(URL_REGEX);
  const looksLikeShareNoise =
    Boolean(urls && urls.length === 1) &&
    (input.includes('复制此链接') ||
      input.includes('打开抖音') ||
      input.includes('打开淘宝') ||
      input.includes('点击链接直接打开') ||
      input.includes('打开小红书') ||
      input.includes('【') ||
      input.includes('b23.tv') ||
      input.includes('v.douyin.com') ||
      input.includes('xhslink.com') ||
      input.includes('m.tb.cn') ||
      input.includes('e.tb.cn') ||
      input.length > urls![0].length + 8);

  if (urls && urls.length === 1 && looksLikeShareNoise && input.length < 360) {
    const cleanUrl = stripTrackingFromUrl(urls[0]);
    return {
      text: cleanUrl,
      changed: cleanUrl !== input,
      mode: 'link',
    };
  }

  // If text has URLs with tracking params, clean them in-place
  let urlCleaned = input.replace(URL_REGEX, (matched) => stripTrackingFromUrl(matched));
  const urlsChanged = urlCleaned !== input;

  // Clean PDF hard-wrapped paragraphs: preserve double newlines, merge single line breaks cleanly
  let normalized = urlCleaned
    .replace(/\r\n/g, '\n')
    .replace(/[ \t\u00A0]+/g, ' ')
    .replace(/ *\n */g, '\n');

  const hasSingleLineBreaks = /[^\n。！？；：.!?;:]\n[^\n]/.test(normalized);
  if (hasSingleLineBreaks) {
    const paragraphs = normalized.split(/\n{2,}/).map((para) => {
      const lines = para.split('\n').filter(Boolean);
      let joined = '';
      for (let i = 0; i < lines.length; i++) {
        const cur = lines[i].trim();
        if (!joined) {
          joined = cur;
        } else {
          const prevChar = joined[joined.length - 1];
          const curChar = cur[0];
          const bothCjk = /[\u4e00-\u9fff]/.test(prevChar) && /[\u4e00-\u9fff]/.test(curChar);
          joined += bothCjk ? cur : ` ${cur}`;
        }
      }
      return joined;
    });
    normalized = paragraphs.join('\n\n');
  } else {
    normalized = normalized.replace(/\n{3,}/g, '\n\n');
  }

  const finalText = normalized.trim();
  const changed = finalText !== input;
  return {
    text: finalText,
    changed,
    mode: urlsChanged ? 'link' : changed ? 'paragraph' : 'none',
  };
}
