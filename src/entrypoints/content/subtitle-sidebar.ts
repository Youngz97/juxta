import { UI_FONT_STACK, mountShadowHost } from '@/entrypoints/content/shadow-ui';
import subtitleStyles from '@/entrypoints/content/subtitle-overlay.css?inline';
import { downloadTextFile, sanitizeFileName } from '@/lib/http';
import { getUiLocale, t } from '@/lib/i18n';
import { exportCuesToSrt, type SubtitleCue } from '@/lib/subtitles/segmenter';
import { formatUsageSummary } from '@/lib/translation/usage';
import type { SubtitleSettings, UsageMetrics } from '@/types';

function formatCueTime(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

export interface SubtitleSidebarCallbacks {
  hostId?: string;
  defaultFileBase?: string;
  getCues: () => SubtitleCue[];
  getActiveIndex: () => number;
  getVideoTitle: () => string;
  getSubtitleSettings: () => SubtitleSettings;
  getUsageState: () => { usage: UsageMetrics; engineLabel: string };
  onSeekToCue: (cue: SubtitleCue) => void;
  onPatchSubtitleSettings: (patch: Partial<SubtitleSettings>) => void;
}

export function createSubtitleSidebar(callbacks: SubtitleSidebarCallbacks) {
  const sidebarHostId = callbacks.hostId ?? 'juxta-subtitle-sidebar-root';
  const defaultFileBase = callbacks.defaultFileBase ?? 'subtitles';

  let host: HTMLDivElement | null = null;
  let panel: HTMLDivElement | null = null;
  let listEl: HTMLDivElement | null = null;
  let metaEl: HTMLDivElement | null = null;
  let modeBtn: HTMLButtonElement | null = null;
  let open = false;
  let searchQuery = '';
  let hovering = false;
  const rowEls = new Map<number, HTMLButtonElement>();

  const ensureMounted = () => {
    if (host && host.isConnected) return;
    const mountParent = document.fullscreenElement || document.body;
    if (!mountParent) return;

    const mounted = mountShadowHost({
      id: sidebarHostId,
      cssText: `position:fixed;top:64px;right:16px;bottom:20px;z-index:2147483645;pointer-events:none;font-family:${UI_FONT_STACK};`,
      styles: subtitleStyles,
      mode: 'closed',
      parent: mountParent,
    });
    host = mounted.host;

    panel = document.createElement('div');
    panel.className = 'jx-sb';
    panel.addEventListener('mouseenter', () => {
      hovering = true;
    });
    panel.addEventListener('mouseleave', () => {
      hovering = false;
    });

    const head = document.createElement('div');
    head.className = 'jx-sb-head';
    const headInfo = document.createElement('div');
    const titleEl = document.createElement('div');
    titleEl.className = 'jx-sb-title';
    titleEl.textContent = t('yt.sidebarHeader');
    metaEl = document.createElement('div');
    metaEl.className = 'jx-sb-meta';
    headInfo.append(titleEl, metaEl);

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'jx-sb-close';
    closeBtn.textContent = '✕';
    closeBtn.addEventListener('click', () => {
      open = false;
      panel?.classList.remove('open');
    });
    head.append(headInfo, closeBtn);

    const tools = document.createElement('div');
    tools.className = 'jx-sb-tools';

    const searchInput = document.createElement('input');
    searchInput.type = 'search';
    searchInput.className = 'jx-sb-search';
    searchInput.placeholder = t('yt.searchPlaceholder');
    const stopKeyBubble = (e: Event) => e.stopPropagation();
    searchInput.addEventListener('keydown', stopKeyBubble);
    searchInput.addEventListener('keyup', stopKeyBubble);
    searchInput.addEventListener('keypress', stopKeyBubble);
    searchInput.addEventListener('input', () => {
      searchQuery = searchInput.value.trim().toLowerCase();
      renderList();
    });

    modeBtn = document.createElement('button');
    modeBtn.type = 'button';
    modeBtn.className = 'jx-sb-btn';
    modeBtn.addEventListener('click', () => {
      const sub = callbacks.getSubtitleSettings();
      callbacks.onPatchSubtitleSettings({ bilingual: !sub.bilingual });
    });

    const exportBiBtn = document.createElement('button');
    exportBiBtn.type = 'button';
    exportBiBtn.className = 'jx-sb-btn';
    exportBiBtn.textContent = t('yt.exportSrt');
    exportBiBtn.addEventListener('click', () => {
      const cues = callbacks.getCues();
      if (cues.length === 0) return;
      const srt = exportCuesToSrt(cues, 'bilingual');
      downloadTextFile(
        srt,
        `${sanitizeFileName(callbacks.getVideoTitle(), defaultFileBase)}.bilingual.srt`,
      );
    });

    const exportTrBtn = document.createElement('button');
    exportTrBtn.type = 'button';
    exportTrBtn.className = 'jx-sb-btn';
    exportTrBtn.textContent = `${t('common.translatedOnly')} SRT`;
    exportTrBtn.addEventListener('click', () => {
      const cues = callbacks.getCues();
      if (cues.length === 0) return;
      const srt = exportCuesToSrt(cues, 'translated');
      downloadTextFile(
        srt,
        `${sanitizeFileName(callbacks.getVideoTitle(), defaultFileBase)}.translated.srt`,
      );
    });

    tools.append(searchInput, modeBtn, exportBiBtn, exportTrBtn);

    listEl = document.createElement('div');
    listEl.className = 'jx-sb-list';

    panel.append(head, tools, listEl);
    mounted.shadow.appendChild(panel);
    renderList();
  };

  const updateMeta = () => {
    const sub = callbacks.getSubtitleSettings();
    if (modeBtn) {
      modeBtn.textContent = sub.bilingual ? t('pill.bilingual') : t('common.translatedOnly');
    }
    if (!metaEl) return;
    const cues = callbacks.getCues();
    if (cues.length === 0) {
      metaEl.textContent = t('yt.empty');
      return;
    }
    const doneCount = cues.filter((c) => Boolean(c.translated)).length;
    const { usage, engineLabel } = callbacks.getUsageState();
    const progress =
      getUiLocale() === 'zh-CN'
        ? `已译 ${doneCount}/${cues.length} 句`
        : `${doneCount}/${cues.length} translated`;
    metaEl.textContent = [progress, engineLabel, formatUsageSummary(usage)]
      .filter(Boolean)
      .join(' · ');
  };

  const renderList = () => {
    updateMeta();
    if (!listEl) return;
    listEl.replaceChildren();
    rowEls.clear();

    const cues = callbacks.getCues();
    if (cues.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'jx-sb-empty';
      empty.textContent = t('yt.empty');
      listEl.appendChild(empty);
      return;
    }

    const activeIndex = callbacks.getActiveIndex();
    const frag = document.createDocumentFragment();
    let matchedCount = 0;

    for (const cue of cues) {
      if (searchQuery) {
        const hay = `${cue.text} ${cue.translated ?? ''}`.toLowerCase();
        if (!hay.includes(searchQuery)) continue;
      }
      matchedCount++;

      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'jx-sb-row';
      if (cue.index === activeIndex) row.classList.add('active');

      const timeEl = document.createElement('span');
      timeEl.className = 'jx-sb-time';
      timeEl.textContent = formatCueTime(cue.startMs);

      const trEl = document.createElement('div');
      trEl.className = 'jx-sb-tr';
      trEl.textContent =
        cue.translated || (cue.status === 'translating' ? t('block.translating') : '');

      const orEl = document.createElement('div');
      orEl.className = 'jx-sb-or';
      orEl.textContent = cue.text;

      row.append(timeEl, trEl, orEl);
      row.addEventListener('click', () => callbacks.onSeekToCue(cue));

      rowEls.set(cue.index, row);
      frag.appendChild(row);
    }

    if (matchedCount === 0) {
      const empty = document.createElement('div');
      empty.className = 'jx-sb-empty';
      empty.textContent = t('yt.noMatch');
      listEl.appendChild(empty);
      return;
    }

    listEl.appendChild(frag);
  };

  return {
    toggle() {
      ensureMounted();
      open = !open;
      panel?.classList.toggle('open', open);
      if (open) {
        renderList();
        const active = callbacks.getActiveIndex();
        if (active >= 0) rowEls.get(active)?.scrollIntoView({ block: 'center' });
      }
    },

    close() {
      open = false;
      panel?.classList.remove('open');
    },

    renderList,
    updateMeta,

    updateRow(cueIndex: number, cue: SubtitleCue) {
      const row = rowEls.get(cueIndex);
      if (!row) return;
      const trEl = row.querySelector('.jx-sb-tr');
      if (trEl) {
        trEl.textContent =
          cue.translated || (cue.status === 'translating' ? t('block.translating') : '');
      }
    },

    highlightActiveRow(prevIndex: number, nextIndex: number) {
      rowEls.get(prevIndex)?.classList.remove('active');
      const nextRow = rowEls.get(nextIndex);
      if (nextRow) {
        nextRow.classList.add('active');
        if (open && !hovering) {
          nextRow.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
        }
      }
    },

    syncFullscreenParent() {
      if (!host) return;
      const mountParent = document.fullscreenElement || document.body;
      if (mountParent && host.parentElement !== mountParent) {
        mountParent.appendChild(host);
      }
    },

    destroy() {
      open = false;
      host?.remove();
      host = null;
      panel = null;
      listEl = null;
      metaEl = null;
      modeBtn = null;
      rowEls.clear();
    },
  };
}
