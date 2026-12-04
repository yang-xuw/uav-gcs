import { useState, type MouseEvent } from 'react';
import { copyText, openContextMenu } from '../../services/contextMenu';
import { showToast } from '../../store/useToastStore';

export const control = 'h-9 w-full min-w-0 rounded-lg border border-slate-700 bg-slate-950 px-3 text-sm text-slate-100 focus:border-cyan-500 focus:outline-none';

const timestampFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const clockFormat = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' });
const shortDateFormat = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });
const dayFormat = new Intl.DateTimeFormat(undefined, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });

export function transferTime(timestampMs: number | null): string {
  return timestampMs === null ? 'Unavailable' : timestampFormat.format(timestampMs);
}

export function clockTime(timestampMs: number): string {
  return clockFormat.format(timestampMs);
}

function startOfDay(timestampMs: number): number {
  const date = new Date(timestampMs);
  date.setHours(0, 0, 0, 0);
  return date.getTime();
}

export function sameDay(left: number, right: number): boolean {
  return startOfDay(left) === startOfDay(right);
}

/** Time of day for today, otherwise a short date, as in the conversation list. */
export function listTime(timestampMs: number, nowMs = Date.now()): string {
  return sameDay(timestampMs, nowMs) ? clockTime(timestampMs) : shortDateFormat.format(timestampMs);
}

export function dayLabel(timestampMs: number, nowMs = Date.now()): string {
  const days = Math.round((startOfDay(nowMs) - startOfDay(timestampMs)) / 86_400_000);
  if (days === 0) return 'Today';
  if (days === 1) return 'Yesterday';
  return dayFormat.format(timestampMs);
}

/**
 * One Add button for files and folders. Native dialogs pick either files or folders, so the
 * button offers both below itself.
 */
export function openAddMenu(event: MouseEvent<HTMLElement>, choose: (directory: boolean) => void): void {
  const owner = event.currentTarget;
  const rect = owner.getBoundingClientRect();
  openContextMenu({
    clientX: rect.left,
    clientY: rect.bottom + 4,
    preventDefault: () => event.preventDefault(),
    stopPropagation: () => event.stopPropagation(),
  }, owner, [
    { id: 'files', label: 'Files…', action: () => choose(false) },
    { id: 'folder', label: 'Folder…', action: () => choose(true) },
  ]);
}

export function useTransferAction() {
  const [busy, setBusy] = useState(false);
  const run = async (operation: () => Promise<void>) => {
    setBusy(true);
    try {
      await operation();
    } catch (error) {
      showToast({ tone: 'error', title: 'LAN Transfer', message: String(error) });
    } finally {
      setBusy(false);
    }
  };
  return { busy, run };
}

export async function copyTransferText(value: string, title: string): Promise<void> {
  await copyText(value);
  showToast({ tone: 'success', title });
}

export function transferSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const exponent = Math.min(4, Math.floor(Math.log(bytes) / Math.log(1024)));
  return `${(bytes / (1024 ** exponent)).toFixed(1)} ${['B', 'KiB', 'MiB', 'GiB', 'TiB'][exponent]}`;
}

export function fileCount(count: number): string {
  return `${count} ${count === 1 ? 'file' : 'files'}`;
}

export function rootSummary(roots: string[], rootCount: number): string {
  const first = roots[0] ?? '';
  return rootCount > 1 ? `${first} +${rootCount - 1} more` : first;
}

const avatarTones = [
  'bg-cyan-900/80 text-cyan-200',
  'bg-emerald-900/80 text-emerald-200',
  'bg-amber-900/70 text-amber-200',
  'bg-violet-900/70 text-violet-200',
  'bg-sky-900/80 text-sky-200',
  'bg-pink-900/70 text-pink-200',
];

export function avatarTone(id: string): string {
  let hash = 0;
  for (const character of id) hash = (hash * 31 + character.charCodeAt(0)) >>> 0;
  return avatarTones[hash % avatarTones.length];
}

export function initials(name: string): string {
  const words = name.trim().split(/[\s_\-.]+/u).filter(Boolean);
  const letters = words.length > 1 ? [words[0], words[1]].map(word => Array.from(word)[0]) : Array.from(words[0] ?? '?').slice(0, 2);
  return letters.join('').toUpperCase();
}

const ADDRESS = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3}):(\d{1,5})$/u;

export function validAddress(value: string): boolean {
  const match = ADDRESS.exec(value.trim());
  if (!match) return false;
  const octets = match.slice(1, 5).map(Number);
  const port = Number(match[5]);
  return octets.every(octet => octet <= 255) && port > 0 && port <= 65535;
}
