/**
 * Phase 5 — runs an upload plan on the platform, in the userscript's order:
 * tax → delete (only if chosen) → simple → variable → composite → update
 * existing (only if chosen) → count / verify → product tax for no-tax accounts.
 *
 * A failing step stops the steps after it (outcome "error"); rejected rows,
 * a count that does not match, or a problem make the outcome "flag".
 */
import type { FileKind, OutputFile } from '../../utils/core/output';
import type { ImportRejection } from '../../utils/core/backdoor';
import type { ExistingChoice, UploadPlan, UploadResult, UploadStep } from '../../utils/core/upload';
import { Platform, TAX_OOS, TAX_S, type TaxCode, type Variant, type ImportLocations } from './platform';
import { arProducts, arRows, arExisting } from '../../utils/core/plural';

export type StepState = 'wait' | 'run' | 'done' | 'warn' | 'error' | 'skip';

export interface RunEvent {
  step: UploadStep['kind'];
  state: StepState;
  done?: number;
  total?: number;
  rejected?: number;
  message?: string;
}

export interface Rejected extends ImportRejection {
  kind: FileKind | 'update';
}

export interface RunInput {
  platform: Platform;
  plan: UploadPlan;
  existing: ExistingChoice | null;
  /** Products in the account before (read when connecting). */
  before: number;
  /** VAT number to use (registered merchant) — empty: not registered. */
  vat: string;
  /** The platform's VAT number when connecting. */
  platformVat: string;
  bytesOf: (f: OutputFile) => Uint8Array;
  onEvent: (e: RunEvent) => void;
  /** The merchant's branches (count, same prices or not) — the import request follows them. */
  locations?: ImportLocations;
  now?: () => Date;
}

export interface RunOutput {
  result: UploadResult;
  rejected: Rejected[];
  /** Products created by this run (for the "added products" file). */
  added: Variant[];
}

const rowCount = (f: OutputFile | undefined) => f?.rows.length ?? 0;

/** Distinct variable products in a file (by product name). */
function variableProducts(f: OutputFile | undefined): number {
  if (!f) return 0;
  const c = f.headers.indexOf('Product Name');
  return c < 0 ? f.products : new Set(f.rows.map((r) => String(r[c] ?? ''))).size;
}

export async function runUpload(input: RunInput): Promise<RunOutput> {
  const { platform: api, plan, onEvent } = input;
  const now = input.now ?? (() => new Date());
  const start = new Date(now().getTime() - 60_000);
  const problems: string[] = [];
  const rejected: Rejected[] = [];
  let outcome = 'ok' as UploadResult['outcome'];
  /** Raises the outcome (ok < flag < error); never lowers it. */
  const raise = (o: 'flag' | 'error') => { if (o === 'error' || outcome === 'ok') outcome = o; };
  let tax: UploadResult['tax'];
  let taxes: TaxCode[] = [];
  let updated = 0;
  const sent: Partial<Record<FileKind, number>> = {};
  const fail = (step: UploadStep['kind'], e: unknown) => {
    raise('error');
    const msg = (e as Error).message;
    problems.push(msg);
    onEvent({ step, state: 'error', message: msg });
  };

  for (const s of plan.steps) onEvent({ step: s.kind, state: 'wait' });

  for (const s of plan.steps) {
    if (outcome === 'error') { onEvent({ step: s.kind, state: 'skip' }); continue; }
    onEvent({ step: s.kind, state: 'run' });
    try {
      if (s.kind === 'tax') {
        taxes = await api.taxes();
        let numberAdded = false;
        if (input.vat && input.platformVat && input.vat !== input.platformVat) {
          raise('flag');
          problems.push(`الرقم الضريبي في التاسك (${input.vat}) يختلف عن المنصة (${input.platformVat}) – ما تغيّرت الضريبة`);
          onEvent({ step: 'tax', state: 'warn', message: 'vat-mismatch' });
          continue;
        }
        if (input.vat && !input.platformVat) { await api.setVatNumber(input.vat); numberAdded = true; }
        const target = Platform.pickTax(taxes, input.vat ? TAX_S : TAX_OOS);
        if (!target) throw new Error(`ما لقيت الضريبة ${input.vat ? TAX_S : TAX_OOS} في الحساب`);
        const changed = await api.setTax(target);
        tax = { vat: input.vat || undefined, settings: changed ? 'set' : 'already', numberAdded };
        onEvent({ step: 'tax', state: 'done' });
      } else if (s.kind === 'delete') {
        await api.deleteAll((done, total) => onEvent({ step: 'delete', state: 'run', done, total }));
        onEvent({ step: 'delete', state: 'done' });
      } else if (s.kind === 'update') {
        if (!taxes.length) taxes = await api.taxes();
        const idOf = new Map(taxes.map((t) => [t.code, t.id]));
        // Price and tax from the client's file; the rest of the product stays as it is.
        const products = plan.updates.flatMap((m) => {
          if (m.accountId === undefined) return [];
          const row: Record<string, unknown> & { productVariantId: Variant['id'] } = { productVariantId: m.accountId };
          if (m.filePrice !== null) row.retailPrice = m.filePrice;
          // The platform requires a taxId on every row: the file's code, else the product's own.
          const taxId = idOf.get(m.fileTax) ?? idOf.get(m.accountTax);
          if (taxId === undefined) {
            rejected.push({ kind: 'update', sku: m.sku, name: m.fileName, message: 'no tax code for this product' });
            return [];
          }
          row.taxId = taxId;
          return [row];
        });
        const r = await api.bulkUpdate(products);
        updated = r.ok;
        const skuOf = new Map(plan.updates.map((m) => [String(m.accountId), m.sku]));
        for (const e of r.errors) rejected.push({ kind: 'update', message: e.error, sku: skuOf.get(String(e.productVariantId)) });
        onEvent({ step: 'update', state: r.errors.length ? 'warn' : 'done', done: r.ok, total: products.length, rejected: r.errors.length });
        if (r.errors.length) raise('flag');
      } else if (s.file) {
        const merchantId = await api.merchantId();
        const res = await api.importFile(input.bytesOf(s.file), s.kind as FileKind, s.file.rows.length, merchantId,
          (p) => onEvent({ step: s.kind, state: 'run', done: p.processed, total: p.expected }), input.locations);
        sent[s.kind as FileKind] = s.file.rows.length;
        for (const r of res.rejected) rejected.push({ ...r, kind: s.kind as FileKind });
        onEvent({ step: s.kind, state: res.rejected.length ? 'warn' : 'done', done: s.file.rows.length - res.rejected.length, total: s.file.rows.length, rejected: res.rejected.length });
        if (res.rejected.length) raise('flag');
      }
    } catch (e) {
      fail(s.kind, e);
    }
  }

  // Count and verify.
  const fileRows = Object.values(sent).reduce((a, b) => a + (b ?? 0), 0);
  let added: Variant[] = [];
  let total: number | null = null;
  let verify: boolean | null = null;
  const rej = (k: FileKind) => rejected.filter((r) => r.kind === k).length;
  if (fileRows) {
    try {
      const expected = fileRows - rejected.filter((r) => r.kind !== 'update').length;
      for (let i = 0; i < 4; i++) {
        added = await api.allVariants(start);
        if (added.length >= expected) break;
        await new Promise((r) => setTimeout(r, rejected.length ? 0 : 8000));
        if (rejected.length) break;
      }
      total = await api.countVariants();
      verify = added.length === expected;
      if (!verify) {
        raise('flag');
        problems.push(`العدد على المنصة (${added.length}) ما يطابق المتوقع (${expected})`);
      }
    } catch (e) {
      problems.push(`ما قدرت أقرأ المنتجات المضافة: ${(e as Error).message}`);
      raise('flag');
    }
  }

  // A no-tax account: every product not taxable.
  if (outcome !== 'error' && tax && !tax.vat) {
    try {
      if (!taxes.length) taxes = await api.taxes();
      const oos = Platform.pickTax(taxes, TAX_OOS);
      const all = await api.allVariants();
      const vat = all.filter((v) => v.taxType && v.taxType !== TAX_OOS);
      if (oos && vat.length) {
        const r = await api.bulkUpdate(vat.map((v) => ({ productVariantId: v.id, taxId: oos.id })));
        tax.productTaxChanged = r.ok;
        if (r.errors.length) { raise('flag'); problems.push(`ما تحوّل ${arProducts(r.errors.length)} لغير خاضع للضريبة`); }
      }
    } catch (e) {
      problems.push(`نوع ضريبة المنتجات: ${(e as Error).message}`);
      raise('flag');
    }
  }

  const steps = plan.steps;
  const fileOf = (k: FileKind) => steps.find((s) => s.kind === k)?.file;
  const result: UploadResult = {
    outcome, when: now(), tax,
    products: fileRows || updated ? {
      mode: plan.deletes ? 'delete' : input.before ? 'keep' : 'new',
      before: input.before,
      fileRows,
      created: fileRows - rejected.filter((r) => r.kind !== 'update').length,
      simple: Math.max(0, rowCount(fileOf('simple')) - rej('simple')),
      variableProducts: variableProducts(fileOf('variable')),
      variableRows: Math.max(0, rowCount(fileOf('variable')) - rej('variable')),
      composite: Math.max(0, rowCount(fileOf('composite')) - rej('composite')),
      updated,
      total,
      verify,
    } : undefined,
    rejected: rejected.length,
    existing: { count: plan.deletes ? 0 : plan.steps.reduce((a, s) => a + s.leftOut, 0), action: input.existing },
    problems,
    attachments: [],
  };
  return { result, rejected, added };
}

/** "Added products" rows for the attachment (header first). */
export function addedRows(added: readonly Variant[]): (string | number | null)[][] {
  return [
    ['SKU', 'Product Name', 'Variant', 'Type', 'Barcode', 'Retail Price', 'Tax'],
    ...added.map((v) => [v.sku ?? '', v.productName ?? '', v.name ?? '', v.productType ?? '', v.barcode ?? '', v.retailPrice ?? null, v.taxType ?? '']),
  ];
}

/**
 * Dry run: the same steps, everything READ from the platform, nothing written
 * (no tax / VAT change, no delete, no upload, no update). Each step says what
 * it would have done — the userscript's "🧪 … كان سيتم …" lines.
 */
export async function dryRunUpload(input: RunInput): Promise<RunOutput> {
  const { platform: api, plan, onEvent } = input;
  const lines: string[] = [];
  const problems: string[] = [];
  let outcome = 'ok' as UploadResult['outcome'];
  const raise = () => { if (outcome === 'ok') outcome = 'flag'; };
  const n = (x: number) => x.toLocaleString('en-US');
  let taxes: TaxCode[] = [];
  for (const s of plan.steps) onEvent({ step: s.kind, state: 'wait' });
  for (const s of plan.steps) {
    onEvent({ step: s.kind, state: 'run' });
    try {
      let msg = '';
      if (s.kind === 'tax') {
        taxes = await api.taxes();
        const cfg = await api.taxConfig();
        if (input.vat && input.platformVat && input.vat !== input.platformVat) {
          raise();
          problems.push(`الرقم الضريبي في التاسك (${input.vat}) يختلف عن المنصة (${input.platformVat}) – الضريبة ما راح تتغيّر`);
          msg = 'vat-mismatch';
        } else {
          if (input.vat && !input.platformVat) lines.push(`🧪 الرقم الضريبي: كان سيتم ضبطه على المنصة ← ${input.vat}`);
          else if (input.vat) lines.push(`الرقم الضريبي: مطابق (${input.vat})`);
          const want = input.vat ? TAX_S : TAX_OOS;
          const target = Platform.pickTax(taxes, want);
          const name = input.vat ? 'ضريبة القيمة المضافة' : 'غير خاضع للضريبة';
          if (!target) { raise(); problems.push(`ما لقيت الضريبة ${want} في الحساب`); }
          else if (String(cfg.value.taxId) === String(target.id)) lines.push(`الضريبة: ${name} (مضبوطة من قبل)`);
          else lines.push(`🧪 الضريبة: كانت ستتغير من "${cfg.value.tax?.code ?? 'فارغ'}" ← ${name}`);
        }
      } else if (s.kind === 'delete') {
        lines.push(`🧪 كان سيتم حذف كل المنتجات (${n(s.count)}) بعد تنزيل نسخة منها`);
      } else if (s.kind === 'update') {
        if (!taxes.length) taxes = await api.taxes();
        const ids = new Set(taxes.map((t) => t.code));
        const noTax = plan.updates.filter((m) => !ids.has(m.fileTax) && !ids.has(m.accountTax)).length;
        lines.push(`🧪 كان سيتم تحديث ${arExisting(plan.updates.length - noTax)} (السعر والضريبة من ملف العميل)`);
        if (noTax) { raise(); problems.push(`${arExisting(noTax)} بدون رمز ضريبة – ما راح يتحدّث`); }
      } else if (s.file) {
        lines.push(`🧪 كان سيتم رفع ${s.file.fileName} – ${arRows(s.file.rows.length)} (${s.file.template})${s.leftOut ? ` – بدون ${arExisting(s.leftOut)}` : ''}`);
        if (s.file.droppedSubcategories) lines.push('⚠ قالب Full فيه عمود تصنيف واحد – التصنيفات الفرعية ما راح تنرفع');
        if (s.file.missingIngredients.length) { raise(); problems.push(`مكوّنات مو موجودة في الملفات: ${s.file.missingIngredients.slice(0, 5).join('، ')}`); }
      }
      onEvent({ step: s.kind, state: msg ? 'warn' : 'done', message: msg || undefined });
    } catch (e) {
      outcome = 'error';
      problems.push((e as Error).message);
      onEvent({ step: s.kind, state: 'error', message: (e as Error).message });
    }
  }
  // A no-tax account: products that would be moved to OOS.
  if (!input.vat && outcome !== 'error' && plan.steps.some((s) => s.kind === 'tax')) {
    try {
      const vat = (await api.allVariants()).filter((v) => v.taxType && v.taxType !== TAX_OOS).length;
      if (vat) lines.push(`🧪 كان سيتم تحويل ${arExisting(vat)} لغير خاضع للضريبة`);
    } catch (e) { problems.push(`نوع ضريبة المنتجات: ${(e as Error).message}`); raise(); }
  }
  const fileRows = plan.steps.reduce((a, s) => a + (s.file ? s.file.rows.length : 0), 0);
  const result: UploadResult = {
    outcome, when: (input.now ?? (() => new Date()))(), dry: true, dryLines: lines,
    tax: plan.steps.some((s) => s.kind === 'tax') ? { vat: input.vat || undefined, settings: 'already' } : undefined,
    products: fileRows ? {
      mode: plan.deletes ? 'delete' : input.before ? 'keep' : 'new', before: input.before, fileRows, created: 0,
      simple: 0, variableProducts: 0, variableRows: 0, composite: 0, updated: 0, total: input.before, verify: null,
    } : undefined,
    rejected: 0,
    existing: { count: plan.deletes ? 0 : plan.steps.reduce((a, s) => a + s.leftOut, 0), action: input.existing },
    problems, attachments: [],
  };
  return { result, rejected: [], added: [] };
}
