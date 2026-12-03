import { t } from '@/lib/i18n';
import type {
  FloatingButtonMode,
  FreeEngineId,
  HoverTriggerKey,
  ProviderProfile,
  SelectionTriggerMode,
  TargetLanguage,
  TranslationMode,
  TranslationTheme,
  UserSettings,
} from '@/types';

export const TARGET_LANGUAGES: ReadonlyArray<{
  value: TargetLanguage;
  label: string;
  promptName: string;
}> = [
  { value: 'zh-CN', label: '简体中文', promptName: 'Simplified Chinese' },
  { value: 'en', label: 'English', promptName: 'English' },
  { value: 'ja', label: '日本語', promptName: 'Japanese' },
  { value: 'ko', label: '한국어', promptName: 'Korean' },
];

export const TRANSLATION_THEMES: ReadonlyArray<{
  value: TranslationTheme;
  readonly label: string;
  readonly description: string;
}> = [
  {
    value: 'clean',
    get label() {
      return t('choice.theme.clean');
    },
    get description() {
      return t('choice.theme.clean.desc');
    },
  },
  {
    value: 'weakening',
    get label() {
      return t('choice.theme.weakening');
    },
    get description() {
      return t('choice.theme.weakening.desc');
    },
  },
  {
    value: 'border',
    get label() {
      return t('choice.theme.border');
    },
    get description() {
      return t('choice.theme.border.desc');
    },
  },
  {
    value: 'subtle',
    get label() {
      return t('choice.theme.subtle');
    },
    get description() {
      return t('choice.theme.subtle.desc');
    },
  },
];

export const FLOATING_BUTTON_MODES: ReadonlyArray<{
  value: FloatingButtonMode;
  readonly label: string;
  readonly description: string;
}> = [
  {
    value: 'auto',
    get label() {
      return t('choice.floating.auto');
    },
    get description() {
      return t('choice.floating.auto.desc');
    },
  },
  {
    value: 'always',
    get label() {
      return t('choice.floating.always');
    },
    get description() {
      return t('choice.floating.always.desc');
    },
  },
  {
    value: 'never',
    get label() {
      return t('choice.floating.never');
    },
    get description() {
      return t('choice.floating.never.desc');
    },
  },
];

export const SELECTION_TRIGGER_MODES: ReadonlyArray<{
  value: SelectionTriggerMode;
  readonly label: string;
  readonly description: string;
}> = [
  {
    value: 'icon',
    get label() {
      return t('choice.selection.icon');
    },
    get description() {
      return t('choice.selection.icon.desc');
    },
  },
  {
    value: 'direct',
    get label() {
      return t('choice.selection.direct');
    },
    get description() {
      return t('choice.selection.direct.desc');
    },
  },
];

export const FREE_ENGINES: ReadonlyArray<{
  value: FreeEngineId;
  readonly label: string;
  readonly shortLabel: string;
  readonly description: string;
}> = [
  {
    value: 'microsoft',
    get label() {
      return t('service.microsoft');
    },
    get shortLabel() {
      return t('service.microsoft.short');
    },
    get description() {
      return t('choice.engine.microsoft.desc');
    },
  },
  {
    value: 'google',
    get label() {
      return t('service.google');
    },
    get shortLabel() {
      return t('service.google.short');
    },
    get description() {
      return t('choice.engine.google.desc');
    },
  },
  {
    value: 'chrome',
    get label() {
      return t('service.chrome');
    },
    get shortLabel() {
      return t('service.chrome.short');
    },
    get description() {
      return t('choice.engine.chrome.desc');
    },
  },
];

export const TRANSLATION_MODES: ReadonlyArray<{
  value: TranslationMode;
  readonly label: string;
  readonly description: string;
}> = [
  {
    value: 'auto',
    get label() {
      return t('choice.mode.auto');
    },
    get description() {
      return t('choice.mode.auto.desc');
    },
  },
  {
    value: 'free',
    get label() {
      return t('choice.mode.free');
    },
    get description() {
      return t('choice.mode.free.desc');
    },
  },
];

export function getFreeEngineShortLabel(engine: FreeEngineId): string {
  return FREE_ENGINES.find((item) => item.value === engine)?.shortLabel ?? t('service.microsoft.short');
}

export function getLanguagePromptName(lang: TargetLanguage): string {
  return TARGET_LANGUAGES.find((item) => item.value === lang)?.promptName ?? 'Simplified Chinese';
}

export function getLanguageDisplayLabel(lang: TargetLanguage): string {
  return TARGET_LANGUAGES.find((item) => item.value === lang)?.label ?? lang;
}

export function isMacPlatform(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent);
}

export function getHoverTriggerKeyLabel(key: HoverTriggerKey): string {
  const mac = isMacPlatform();
  if (key === 'Alt') return mac ? 'Option (⌥)' : 'Alt';
  if (key === 'Shift') return 'Shift (⇧)';
  if (key === 'Control') return mac ? 'Control (⌃)' : 'Ctrl';
  return t('choice.hoverKey.off');
}

export function getToggleShortcutLabel(): string {
  return isMacPlatform() ? 'Option + S' : 'Alt + S';
}

export async function readBoundToggleShortcut(): Promise<string> {
  try {
    const cmds = await chrome.commands?.getAll?.();
    const cmd = cmds?.find((c) => c.name === 'toggle-translate');
    if (cmd) return cmd.shortcut || t('shortcut.unbound');
  } catch {
    // ignore outside extension runtime
  }
  return getToggleShortcutLabel();
}

export function createDefaultProfiles(): ProviderProfile[] {
  return [
    {
      id: 'preset-openrouter',
      name: 'OpenRouter',
      apiFormat: 'openai',
      baseUrl: 'https://openrouter.ai/api/v1',
      apiKey: '',
      model: 'deepseek/deepseek-v3.2',
      authMode: 'bearer',
    },
    {
      id: 'preset-deepseek',
      name: 'DeepSeek',
      apiFormat: 'openai',
      baseUrl: 'https://api.deepseek.com/v1',
      apiKey: '',
      model: 'deepseek-chat',
      authMode: 'bearer',
    },
  ];
}

export function createDefaultSettings(): UserSettings {
  const profiles = createDefaultProfiles();
  return {
    activeProfileId: profiles[0].id,
    profiles,
    targetLang: 'zh-CN',
    displayMode: 'bilingual',
    theme: 'clean',
    floatingButtonMode: 'auto',
    hiddenFloatingDomains: [],
    enableSelectionTranslate: true,
    selectionTriggerMode: 'icon',
    enableHoverTranslate: true,
    hoverTriggerKey: 'Alt',
    translationMode: 'auto',
    freeEngine: 'microsoft',
    subtitle: {
      enabled: true,
      bilingual: true,
      fontSize: 20,
      bgOpacity: 0.72,
      useLlmSegmentation: true,
      positionX: 50,
      positionY: 10,
    },
    sitePolicies: {},
    glossary: [],
    inputTranslate: {
      enabled: true,
      triggerByTripleSpace: true,
      targetLang: 'en',
    },
  };
}
