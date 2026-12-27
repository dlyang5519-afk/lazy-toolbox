import { BellRing, ClipboardPaste, Download, Film, ImageDown } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import type { ModuleId } from '../types';

export interface ToolboxModuleDef {
  id: ModuleId;
  label: string;
  shortLabel: string;
  subtitle: string;
  icon: LucideIcon;
  acceptsDrop?: ('image' | 'video' | 'file')[];
}

/**
 * Declarative module registry.
 * To add a new tool in the future, drop a view component in src/modules/
 * and register a single entry here.
 */
export const TOOLBOX_MODULES: ToolboxModuleDef[] = [
  {
    id: 'reminders',
    label: '提醒中心',
    shortLabel: '提醒',
    subtitle: '吃药、喝水、到期提醒统一管',
    icon: BellRing,
  },
  {
    id: 'clipboard',
    label: '剪贴板中转',
    shortLabel: '中转',
    subtitle: '跨端无感互传文字、图片与文件',
    icon: ClipboardPaste,
    acceptsDrop: ['image', 'video', 'file'],
  },
  {
    id: 'compress',
    label: '图片工坊',
    shortLabel: '图片',
    subtitle: '压图、无脑转 JPG 与一键拼长图',
    icon: ImageDown,
    acceptsDrop: ['image'],
  },
  {
    id: 'media',
    label: '音视频工坊',
    shortLabel: '音视频',
    subtitle: '抽音频、微信压视频、做表情包',
    icon: Film,
    acceptsDrop: ['video'],
  },
  {
    id: 'software',
    label: '开源软件库',
    shortLabel: '软件库',
    subtitle: '精选 GitHub 工具自动拉最新版',
    icon: Download,
  },
];
