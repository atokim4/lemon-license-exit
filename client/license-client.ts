/**
 * Drop-in for the three license functions of @lemonsqueezy/lemonsqueezy.js. The SDK hard-codes
 * https://api.lemonsqueezy.com, so apps that use it can't just change a base URL. Copy this file
 * into your app and change one import:
 *
 *   - import { activateLicense, validateLicense, deactivateLicense } from '@lemonsqueezy/lemonsqueezy.js';
 *   + import { createLicenseClient } from './license-client';
 *   + const { activateLicense, validateLicense, deactivateLicense } = createLicenseClient('https://licenses.example.com');
 *
 * Same arguments, same { statusCode, data, error } result. No dependencies; works in Node 18+,
 * browsers, Electron, Raycast, Obsidian and Workers.
 */
export interface LicenseResult<T> { statusCode: number | null; data: T | null; error: Error | null }

export function createLicenseClient(baseUrl: string, fetchImpl: typeof fetch = (...a) => fetch(...a)) {
  const base = baseUrl.replace(/\/+$/, '');
  async function call<T>(path: string, fields: Record<string, string | undefined>): Promise<LicenseResult<T>> {
    const body = new URLSearchParams();
    for (const [k, v] of Object.entries(fields)) if (v !== undefined) body.set(k, v);
    try {
      const res = await fetchImpl(`${base}${path}`, {
        method: 'POST',
        headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
        body: body.toString(),
      });
      const data = (await res.json()) as T & { error?: string };
      if (res.ok) return { statusCode: res.status, data, error: null };
      const error = new Error(res.statusText || 'License API error');
      error.name = 'Lemon Squeezy Error';
      (error as Error & { cause?: unknown }).cause = data?.error ?? 'unknown cause';
      return { statusCode: res.status, data, error };
    } catch (e) {
      return { statusCode: null, data: null, error: e as Error };
    }
  }
  return {
    activateLicense: (licenseKey: string, instanceName: string) =>
      call<ActivateLicense>('/v1/licenses/activate', { license_key: licenseKey, instance_name: instanceName }),
    validateLicense: (licenseKey: string, instanceId?: string) =>
      call<ValidateLicense>('/v1/licenses/validate', { license_key: licenseKey, instance_id: instanceId }),
    deactivateLicense: (licenseKey: string, instanceId: string) =>
      call<DeactivateLicense>('/v1/licenses/deactivate', { license_key: licenseKey, instance_id: instanceId }),
  };
}

interface LicenseKeyInfo { id: number; status: 'inactive' | 'active' | 'expired' | 'disabled'; key: string; activation_limit: number | null; activation_usage: number; created_at: string; expires_at: string | null }
interface Meta { store_id: number; order_id: number; order_item_id: number; product_id: number; product_name: string; variant_id: number; variant_name: string; customer_id: number; customer_name: string; customer_email: string }
interface Instance { id: string; name: string; created_at: string }
export interface ActivateLicense { activated: boolean; error: string | null; license_key: LicenseKeyInfo; instance?: Instance; meta: Meta }
export interface ValidateLicense { valid: boolean; error: string | null; license_key: LicenseKeyInfo; instance: Instance | null; meta: Meta }
export interface DeactivateLicense { deactivated: boolean; error: string | null; license_key: LicenseKeyInfo; meta: Meta }
