/**
 * LLM endpoint URL validation, SSRF cloud-metadata blocking, and provider header construction.
 */
import { SafeUserError } from '@/lib/http';
import { t } from '@/lib/i18n';
import type { ProviderAuthMode, ProviderProfile } from '@/types';

const BLOCKED_METADATA_HOSTS = new Set([
  '169.254.169.254',
  '100.100.100.200',
  'metadata.google.internal',
  'metadata.goog',
  'metadata.tencentyun.com',
  '[fd00:ec2::254]',
]);

const OPENROUTER_REFERER = 'https://github.com/duanqy1995/juxta';
const OPENROUTER_TITLE = 'Juxta';
const ANTHROPIC_VERSION = '2023-06-01';
const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

const SENSITIVE_HEADER_NAMES = new Set([
  'authorization',
  'proxy-authorization',
  'cookie',
  'set-cookie',
  'x-api-key',
  'api-key',
  'x-goog-api-key',
]);

const SENSITIVE_HEADER_NAME_RE =
  /(token|secret|key|auth|cookie|session|password|passwd|credential|jwt|bearer)/i;

const SENSITIVE_HEADER_VALUE_RE =
  /^(?:bearer|basic|token)\s+\S|^(?:sk-|sk-ant-|AIza[0-9A-Za-z_-]{20,}|gh[pousr]_|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.)/i;

export function isSensitiveHeaderEntry(name: string, value: string): boolean {
  const lower = name.trim().toLowerCase();
  if (!lower) return false;
  if (SENSITIVE_HEADER_NAMES.has(lower) || SENSITIVE_HEADER_NAME_RE.test(lower)) return true;
  return SENSITIVE_HEADER_VALUE_RE.test(value.trim());
}

/** True when a provider profile transmits any API key or credential-like custom header. */
export function hasCredentialTransport(profile: ProviderProfile): boolean {
  if (profile.apiKey.trim() && resolveDefaultAuthMode(profile) !== 'none') return true;
  for (const [k, v] of Object.entries(profile.customHeaders ?? {})) {
    if (v.trim() && isSensitiveHeaderEntry(k, v)) return true;
  }
  return false;
}

export function isBlockedTargetHost(hostname: string): boolean {
  // Normalize FQDN trailing dots (e.g. `metadata.google.internal.`) so DNS root suffix cannot bypass checks.
  const host = hostname.trim().toLowerCase().replace(/\.+$/, '');
  if (!host) return true;
  if (BLOCKED_METADATA_HOSTS.has(host)) return true;
  // IPv4 link-local (cloud metadata range 169.254.0.0/16)
  if (/^169\.254\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
  // IPv6 link-local fe80::/10
  if (/^\[fe[89ab][0-9a-f]:/i.test(host)) return true;
  // IPv4-mapped (`::ffff:`), IPv4-translated (`::ffff:0:`), IPv4-compatible (`::`), and NAT64 (`64:ff9b::` / `64:ff9b:1::`)
  // forms of 169.254.0.0/16 (`a9fe:xxxx`) and 100.100.100.200 (`6464:64c8`)
  if (/^\[(?:64:ff9b:(?:1:)?:|::(?:ffff:(?:0:)?)?)(?:a9fe:[0-9a-f]{1,4}|6464:64c8|169\.254\.\d{1,3}\.\d{1,3}|100\.100\.100\.200)\]$/i.test(host)) {
    return true;
  }
  return false;
}

/** True for loopback hosts (Ollama, LM Studio, vLLM, or local benchmark mock on this machine). */
export function isLoopbackUrl(rawUrl: string): boolean {
  try {
    const host = new URL(rawUrl.trim()).hostname.toLowerCase().replace(/\.+$/, '');
    return (
      host === 'localhost' ||
      host === '0.0.0.0' ||
      host === '[::1]' ||
      /^127(?:\.\d{1,3}){3}$/.test(host)
    );
  } catch {
    return false;
  }
}

/** Parse a user-supplied base URL, accepting only safe http(s) endpoints without embedded credentials. */
export function parseHttpUrl(rawBaseUrl: string): URL {
  const trimmed = rawBaseUrl.trim();
  if (!trimmed) throw new SafeUserError(t('error.baseUrl.empty'));
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new SafeUserError(t('error.baseUrl.invalid'));
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new SafeUserError(t('error.baseUrl.protocol'));
  }
  if (parsed.username || parsed.password) {
    throw new SafeUserError(t('error.baseUrl.invalid'));
  }
  if (isBlockedTargetHost(parsed.hostname)) {
    throw new SafeUserError(t('error.baseUrl.invalid'));
  }
  return parsed;
}

/** Refuse sending secret API keys over unencrypted HTTP except to localhost loopback. */
export function assertSafeKeyTransport(endpointUrl: string, hasApiKey: boolean): void {
  if (!hasApiKey) return;
  const parsed = parseHttpUrl(endpointUrl);
  if (parsed.protocol === 'http:' && !isLoopbackUrl(endpointUrl)) {
    throw new SafeUserError(t('error.baseUrl.httpsRequired'));
  }
}

function isBarePath(path: string): boolean {
  return path === '' || path === '/';
}

function withPathSuffix(rawBaseUrl: string, suffix: string, defaultPrefix: string): string {
  const parsed = parseHttpUrl(rawBaseUrl);
  const path = parsed.pathname.replace(/\/+$/, '');
  if (path.endsWith(suffix)) parsed.pathname = path;
  else parsed.pathname = isBarePath(path) ? `${defaultPrefix}${suffix}` : `${path}${suffix}`;
  return parsed.toString();
}

export function buildChatCompletionsUrl(rawBaseUrl: string, exactEndpoint = false): string {
  if (exactEndpoint) return parseHttpUrl(rawBaseUrl).toString();
  return withPathSuffix(rawBaseUrl, '/chat/completions', '/v1');
}

export function buildAnthropicMessagesUrl(rawBaseUrl: string, exactEndpoint = false): string {
  if (exactEndpoint) return parseHttpUrl(rawBaseUrl).toString();
  return withPathSuffix(rawBaseUrl, '/messages', '/v1');
}

export function buildGeminiGenerateUrl(
  rawBaseUrl: string,
  model: string,
  stream: boolean,
  exactEndpoint = false,
): string {
  const parsed = parseHttpUrl(rawBaseUrl);
  if (exactEndpoint) return parsed.toString();
  const path = parsed.pathname.replace(/\/+$/, '');
  if (!/:(stream)?generateContent$/i.test(path)) {
    const cleanModel = model.trim().replace(/^models\//, '');
    const action = stream ? 'streamGenerateContent' : 'generateContent';
    parsed.pathname = `${isBarePath(path) ? '/v1beta' : path}/models/${encodeURIComponent(cleanModel)}:${action}`;
  }
  if (stream && !parsed.searchParams.has('alt')) parsed.searchParams.set('alt', 'sse');
  return parsed.toString();
}

export function buildEndpointUrl(profile: ProviderProfile, stream: boolean): string {
  switch (profile.apiFormat) {
    case 'anthropic':
      return buildAnthropicMessagesUrl(profile.baseUrl, profile.exactEndpoint);
    case 'gemini':
      return buildGeminiGenerateUrl(
        profile.baseUrl,
        profile.model || 'gemini-2.5-flash',
        stream,
        profile.exactEndpoint,
      );
    default:
      return buildChatCompletionsUrl(profile.baseUrl, profile.exactEndpoint);
  }
}

export function buildModelsUrl(profile: ProviderProfile): string {
  const parsed = parseHttpUrl(profile.baseUrl);
  const path = parsed.pathname
    .replace(/\/+$/, '')
    .replace(/\/chat\/completions$/, '')
    .replace(/\/messages$/, '');
  const base = isBarePath(path) ? (profile.apiFormat === 'gemini' ? '/v1beta' : '/v1') : path;
  parsed.pathname = base.endsWith('/models') ? base : `${base}/models`;
  return parsed.toString();
}

/** Origin a secret is bound to; changing the endpoint origin invalidates the stored key. */
export function endpointOrigin(baseUrl: string): string {
  try {
    return parseHttpUrl(baseUrl).origin;
  } catch {
    return '';
  }
}

// ---------------------------------------------------------------------------
// Provider request headers
// ---------------------------------------------------------------------------

function assertLatin1(label: string, value: string): void {
  for (let i = 0; i < value.length; i++) {
    if (value.charCodeAt(i) > 255) {
      throw new SafeUserError(t('error.header.nonLatin1', { label }));
    }
  }
}

function setHeader(headers: Record<string, string>, name: string, value: string): void {
  const lower = name.toLowerCase();
  if (UNSAFE_KEYS.has(lower)) return;
  for (const existing of Object.keys(headers)) {
    if (existing.toLowerCase() === lower) delete headers[existing];
  }
  headers[name] = value;
}

function isOpenRouterHost(url: string): boolean {
  try {
    const host = new URL(url).hostname.toLowerCase().replace(/\.+$/, '');
    return host === 'openrouter.ai' || host.endsWith('.openrouter.ai');
  } catch {
    return false;
  }
}

function isAnthropicOfficialHost(url: string): boolean {
  try {
    const host = new URL(url).hostname.toLowerCase().replace(/\.+$/, '');
    return host === 'api.anthropic.com' || host.endsWith('.anthropic.com');
  } catch {
    return false;
  }
}

export function resolveDefaultAuthMode(
  profile: Pick<ProviderProfile, 'apiFormat' | 'authMode'>,
): ProviderAuthMode {
  if (profile.authMode) return profile.authMode;
  return profile.apiFormat === 'anthropic' || profile.apiFormat === 'gemini' ? 'x-api-key' : 'bearer';
}

/**
 * Request headers for a provider call. Custom headers are applied first so they cannot
 * override protocol Content-Type or explicit authentication headers.
 */
export function buildProviderHeaders(
  profile: ProviderProfile,
  endpointUrl: string,
): Record<string, string> {
  const headers: Record<string, string> = {};

  for (const [rawName, rawValue] of Object.entries(profile.customHeaders ?? {})) {
    const name = rawName.trim();
    const value = rawValue.trim();
    if (!name || !value || UNSAFE_KEYS.has(name.toLowerCase())) continue;
    assertLatin1(name, name);
    assertLatin1(name, value);
    setHeader(headers, name, value);
  }

  setHeader(headers, 'Content-Type', 'application/json');

  const key = profile.apiKey.trim();
  const authMode = resolveDefaultAuthMode(profile);
  if (key && authMode !== 'none') {
    assertLatin1('API key', key);
    if (authMode === 'custom-header') {
      const headerName = profile.authHeaderName?.trim();
      if (!headerName) throw new SafeUserError(t('error.auth.headerNameMissing'));
      assertLatin1(headerName, headerName);
      setHeader(headers, headerName, key);
    } else if (authMode === 'bearer') {
      setHeader(headers, 'Authorization', `Bearer ${key}`);
    } else if (authMode === 'api-key') {
      setHeader(headers, 'api-key', key);
    } else if (profile.apiFormat === 'gemini') {
      setHeader(headers, 'x-goog-api-key', key);
    } else {
      setHeader(headers, 'x-api-key', key);
    }
  }

  if (profile.apiFormat === 'anthropic') {
    setHeader(headers, 'anthropic-version', ANTHROPIC_VERSION);
    if (isAnthropicOfficialHost(endpointUrl)) {
      setHeader(headers, 'anthropic-dangerous-direct-browser-access', 'true');
    }
  }

  if (isOpenRouterHost(endpointUrl)) {
    setHeader(headers, 'HTTP-Referer', OPENROUTER_REFERER);
    setHeader(headers, 'X-Title', OPENROUTER_TITLE);
  }

  return headers;
}
