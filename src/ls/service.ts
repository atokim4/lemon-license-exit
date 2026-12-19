import type { Repo } from '../db/repo.ts';
import { INACTIVE_SUB_STATES, LS_ERRORS, requiredFieldMessage } from './errors.ts';
import { instanceJson, isExpired, licenseKeyJson, metaJson } from './shapes.ts';

export interface ApiResponse { status: number; body: Record<string, unknown> }
type Fields = Record<string, string | undefined>;

const present = (v: string | undefined): v is string => typeof v === 'string' && v.trim() !== '';

function missing(flag: string, fields: Fields, required: string[]): ApiResponse | null {
  const field = required.find((f) => !present(fields[f]));
  return field ? { status: 422, body: { [flag]: false, error: requiredFieldMessage(field) } } : null;
}

/** Lemon Squeezy License API semantics, endpoint by endpoint, per docs.lemonsqueezy.com/api/license-api. */
export class LicenseService {
  private repo: Repo;
  private now: () => Date;
  private newId: () => string;
  constructor(repo: Repo, now: () => Date = () => new Date(), newId: () => string = () => crypto.randomUUID()) {
    this.repo = repo;
    this.now = now;
    this.newId = newId;
  }

  async activate(f: Fields): Promise<ApiResponse> {
    const bad = missing('activated', f, ['license_key', 'instance_name']);
    if (bad) return bad;
    const found = await this.repo.findByKey(f.license_key!.trim());
    if (!found) return { status: 404, body: { activated: false, error: LS_ERRORS.keyNotFound.message, license_key: null, meta: null } };
    const now = this.now();
    const { license } = found;
    const fail = (e: { status: number; message: string }, usage: number): ApiResponse => ({
      status: e.status,
      body: { activated: false, error: e.message, license_key: licenseKeyJson(license, usage, now), meta: metaJson(license) },
    });
    if (license.disabled) return fail(LS_ERRORS.disabled, found.usage);
    if (isExpired(license, now)) return fail(LS_ERRORS.expired, found.usage);
    if (license.sub_status && INACTIVE_SUB_STATES.has(license.sub_status)) return fail(LS_ERRORS.subscriptionInactive, found.usage);
    const r = await this.repo.activate(license.id, f.instance_name!, this.newId(), now.toISOString());
    if (!r.ok) {
      if (r.reason === 'not_found') return { status: 404, body: { activated: false, error: LS_ERRORS.keyNotFound.message, license_key: null, meta: null } };
      return fail(LS_ERRORS.activationLimit, r.usage);
    }
    return {
      status: 200,
      body: { activated: true, error: null, license_key: licenseKeyJson(r.license, r.usage, now), instance: instanceJson(r.instance), meta: metaJson(r.license) },
    };
  }

  async validate(f: Fields): Promise<ApiResponse> {
    const bad = missing('valid', f, ['license_key']);
    if (bad) return bad;
    const found = await this.repo.findByKey(f.license_key!.trim());
    if (!found) return { status: 404, body: { valid: false, error: LS_ERRORS.keyNotFound.message, license_key: null, instance: null, meta: null } };
    const now = this.now();
    const { license, usage } = found;
    let instance: ReturnType<typeof instanceJson> | null = null;
    const base = () => ({ license_key: licenseKeyJson(license, usage, now), instance, meta: metaJson(license) });
    if (present(f.instance_id)) {
      const inst = await this.repo.findInstance(license.id, f.instance_id.trim());
      if (!inst) return { status: 404, body: { valid: false, error: LS_ERRORS.instanceNotFound.message, ...base() } };
      instance = instanceJson(inst);
    }
    if (license.disabled) return { status: 400, body: { valid: false, error: LS_ERRORS.disabled.message, ...base() } };
    if (isExpired(license, now)) return { status: 400, body: { valid: false, error: LS_ERRORS.expired.message, ...base() } };
    return { status: 200, body: { valid: true, error: null, ...base() } };
  }

  async deactivate(f: Fields): Promise<ApiResponse> {
    const bad = missing('deactivated', f, ['license_key', 'instance_id']);
    if (bad) return bad;
    const found = await this.repo.findByKey(f.license_key!.trim());
    if (!found) return { status: 404, body: { deactivated: false, error: LS_ERRORS.keyNotFound.message, license_key: null, meta: null } };
    const now = this.now();
    const { license } = found;
    const ok = await this.repo.deactivate(license.id, f.instance_id!.trim());
    const usage = ok ? await this.repo.usage(license.id) : found.usage;
    const base = { license_key: licenseKeyJson(license, usage, now), meta: metaJson(license) };
    if (!ok) return { status: 404, body: { deactivated: false, error: LS_ERRORS.instanceNotFound.message, ...base } };
    return { status: 200, body: { deactivated: true, error: null, ...base } };
  }
}
