/**
 * API keys live in the extension origin's IndexedDB (`juxta-secrets-v1`), unreachable from
 * webpage content scripts. Each key is bound to the `endpointOrigin(baseUrl)` it was saved for:
 * changing a profile's Base URL to another origin refuses to attach the previous origin's key.
 */
import { endpointOrigin } from '@/lib/llm/transport';
import type { ProviderProfile, UserSettings } from '@/types';

const DB_NAME = 'juxta-secrets-v1';
const STORE = 'kv';
const RECORD = 'profile-keys';
const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export interface StoredSecret {
  key: string;
  /** Origin of the Base URL the key was saved for; '' for legacy bare-string records. */
  origin: string;
}

export type SecretMap = Record<string, StoredSecret>;

let dbPromise: Promise<IDBDatabase> | null = null;
let memoryFallback: SecretMap = {};

function isSafeId(id: string): boolean {
  return Boolean(id && !UNSAFE_KEYS.has(id));
}

function getOwnSecret(secrets: SecretMap, id: string): StoredSecret | undefined {
  return isSafeId(id) && Object.hasOwn(secrets, id) ? secrets[id] : undefined;
}

function openDb(): Promise<IDBDatabase> {
  dbPromise ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE);
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onclose = () => {
        dbPromise = null;
      };
      db.onversionchange = () => {
        db.close();
        dbPromise = null;
      };
      resolve(db);
    };
    req.onerror = () => {
      dbPromise = null;
      reject(req.error);
    };
  });
  return dbPromise;
}

function sanitize(raw: unknown): SecretMap {
  const out: SecretMap = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [id, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!Object.hasOwn(raw, id) || !isSafeId(id)) continue;
    if (typeof value === 'string') {
      if (value.trim()) out[id] = { key: value.trim(), origin: '' };
      continue;
    }
    if (!value || typeof value !== 'object') continue;
    const { key, origin } = value as Partial<StoredSecret>;
    if (typeof key === 'string' && key.trim() && typeof origin === 'string') {
      out[id] = { key: key.trim(), origin };
    }
  }
  return out;
}

export async function loadSecrets(): Promise<SecretMap> {
  if (typeof indexedDB === 'undefined') return { ...memoryFallback };
  try {
    const db = await openDb();
    return await new Promise((resolve) => {
      const req = db.transaction(STORE, 'readonly').objectStore(STORE).get(RECORD);
      req.onsuccess = () => resolve(sanitize(req.result));
      req.onerror = () => resolve({ ...memoryFallback });
    });
  } catch {
    return { ...memoryFallback };
  }
}

export async function saveSecrets(secrets: SecretMap): Promise<void> {
  const cleaned = sanitize(secrets);
  memoryFallback = cleaned;
  if (typeof indexedDB === 'undefined') return;
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).put(cleaned, RECORD);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

/**
 * Compute the updated secret map when saving profiles from a trusted context.
 * - New plaintext `profile.apiKey` binds to `endpointOrigin(profile.baseUrl)`.
 * - Existing stored key is retained ONLY if `hasApiKey` is still true AND its `origin` still matches.
 */
export function bindSecrets(profiles: ProviderProfile[], existing: SecretMap = {}): SecretMap {
  const out: SecretMap = {};
  for (const profile of profiles) {
    if (!isSafeId(profile.id)) continue;
    const origin = endpointOrigin(profile.baseUrl);
    if (!origin) continue;
    const inlineKey = profile.apiKey.trim();
    if (inlineKey) {
      out[profile.id] = { key: inlineKey, origin };
      continue;
    }
    const prev = getOwnSecret(existing, profile.id);
    if (prev && profile.hasApiKey && prev.origin === origin) {
      out[profile.id] = prev;
    }
  }
  return out;
}

/** Bind legacy bare keys (saved with empty `origin`) to the profile's current endpoint once. */
export function bindLegacySecrets(profiles: ProviderProfile[], secrets: SecretMap): SecretMap | null {
  let changed = false;
  const out: SecretMap = { ...secrets };
  for (const profile of profiles) {
    const secret = getOwnSecret(out, profile.id);
    if (secret && !secret.origin) {
      const origin = endpointOrigin(profile.baseUrl);
      if (origin) out[profile.id] = { key: secret.key, origin };
      else delete out[profile.id];
      changed = true;
    }
  }
  return changed ? out : null;
}

/** Attach stored keys ONLY to profiles whose endpoint origin matches the saved origin. */
export function hydrateProfiles(profiles: ProviderProfile[], secrets: SecretMap): ProviderProfile[] {
  return profiles.map((profile) => {
    const origin = endpointOrigin(profile.baseUrl);
    const inline = profile.apiKey.trim();
    if (inline && origin) {
      return { ...profile, apiKey: inline, hasApiKey: true };
    }
    const secret = getOwnSecret(secrets, profile.id);
    const apiKey = secret && origin && secret.origin === origin ? secret.key : '';
    return { ...profile, apiKey, hasApiKey: apiKey ? true : undefined };
  });
}

export function hydrateSettings(settings: UserSettings, secrets: SecretMap): UserSettings {
  return { ...settings, profiles: hydrateProfiles(settings.profiles, secrets) };
}

/**
 * Hydrate a single profile passed to `TEST_CONNECTION` / `FETCH_MODELS`.
 * Refuses to attach a stored key if `profile.baseUrl` was changed to a different origin!
 */
export function hydrateProfileForRequest(profile: ProviderProfile, secrets: SecretMap): ProviderProfile {
  const inline = profile.apiKey.trim();
  if (inline) return { ...profile, apiKey: inline, hasApiKey: true };
  const origin = endpointOrigin(profile.baseUrl);
  const secret = getOwnSecret(secrets, profile.id);
  const apiKey = secret && origin && secret.origin === origin ? secret.key : '';
  return { ...profile, apiKey, hasApiKey: apiKey ? true : undefined };
}
