/**
 * Auto Import — phase 3: check, fix, tax.
 *
 *   A. Summary — every issue grouped by rule: must fix / needs your OK / fixed
 *      automatically, each with before → after and accept / reject / undo.
 *   B. Issue details — the rows behind one issue, editable; delete a row.
 *   C. Tax — the VAT number, the decision upload waits for, the Zoho note.
 *
 * The rules and decisions live in utils/core/review.ts and tax.ts (tested
 * there); this file shows them and records the user's choices.
 */
import React, { useEffect, useMemo, useState } from 'react';
import { XCircle, AlertTriangle, CheckCircle2, Info, Download, Trash2, RotateCcw, ArrowLeft, ArrowRight, Copy, Layers } from 'lucide-react';
import * as XLSX from 'xlsx';
import type { LogEntry } from '../types';
import { FIELDS, RULES, isBooleanX, normalizeBoolean, type RuleId, type Severity } from '../utils/core/validate';
import {
  runChecks, groupFindings, readiness, decisionFor, issueReport, BLOCKS_WHEN_REJECTED, NEEDS_DECISION, GENERATED_INFO, DUP_RULES, isPending, cellKey, cellText, before, after,
  type CheckRun, type Decisions, type ReviewEdits, type IssueGroup, type Decision,
} from '../utils/core/review';
import { planTax, summarizeTaxColumn, taxMarks, knownVat, isValidVatNumber, type TaxDecision, type VatSources } from '../utils/core/tax';
import { learnedFixes, countFixed, type LearnedFix } from '../utils/core/learning';
import { useLearning, updateLearning } from '../services/learningStore';
import LearnedCard, { type LearnedGroup } from './LearnedCard';
import { arPlural, arRows, arProducts, enCount } from '../utils/core/plural';

export interface ReviewState {
  edits: ReviewEdits;
  decisions: Decisions;
  /** Rows the user edited, per rule, so a fixed row stays listed (green). */
  touched: Record<string, number[]>;
  /** Phase 7: the learned fixes were put in the edits; rules the user undid; "ask" rules answered. */
  learned?: { applied: boolean; off: string[]; asked: string[] };
}

export const EMPTY_REVIEW: ReviewState = { edits: { cells: {}, deleted: [] }, decisions: { rules: {}, rows: {} }, touched: {} };

export interface TaxState {
  decision?: TaxDecision;
  /** The VAT number typed in the "has VAT" choice. */
  typed: string;
  /** Registered merchant: what the products the client marked "out of scope" get. No default. */
  explicitOos?: 'oos' | 's';
}

export const DEFAULT_TAX: TaxState = { decision: { kind: 'ask' }, typed: '' };

interface Props {
  fileName: string;
  headers: string[];
  rows: unknown[][];
  /** Row in the file (0-based) of each data row. */
  sourceRows: number[];
  fields: Record<string, number[]>;
  variableRows: ReadonlySet<number>;
  /** SKUs of the file's other sheets, for the composite ingredient check. */
  knownSkus?: readonly unknown[];
  review: ReviewState;
  onReview: (next: ReviewState) => void;
  tax: TaxState;
  onTax: (next: TaxState) => void;
  vatSources?: VatSources;
  lang: 'ar' | 'en';
  addLog: (msg: string, type?: LogEntry['type']) => void;
  onBack: () => void;
  /** Back to phase 2's column mapping (words in the barcode column). */
  onMapping?: () => void;
  /** Go to phase 4. */
  onNext?: () => void;
  /** Every new check result, for phase 4. */
  onRun?: (run: CheckRun) => void;
  /** Open on this tab (phase 4 sends the user back to the tax decision). */
  initialTab?: 'a' | 'b' | 'c';
  sheetPicker?: React.ReactNode;
  /** The client's hash when the account is known (rules limited to one client). */
  client?: string;
  /** Behavior log: the merchant is registered, rows marked "out of scope", and the choice (if any). */
  onTaxSeen?: (seen: { registered: boolean; oosRows: number; chosen?: 'oos' | 's' }) => void;
  /** Template filler rows left out of the sheet (no name, SKU, barcode or option), as file row numbers (1-based). */
  skippedRows?: number[];
}

const T = {
  ar: {
    tabA: 'أ. ملخص الفحص', tabB: 'ب. تفاصيل مشكلة', tabC: 'ج. الضريبة',
    rows: 'صف اتفحص', auto: 'إصلاح تلقائي (آمن)', confirm: 'إصلاح يحتاج موافقتك', block: 'لازم تصلحها أنت — توقف الرفع',
    readiness: 'جاهزية الملف', left: (n: number) => `${arPlural(n, { zero: 'ولا مشكلة', one: 'مشكلة واحدة', two: 'مشكلتين', few: '{n} مشاكل', many: '{n} مشكلة' })} باقية قبل ما يصير جاهز`, ready: 'الملف جاهز ✓',
    byType: 'المشاكل حسب النوع', acceptSafe: 'اقبل كل الآمن', report: 'تقرير Excel',
    sec: { block: 'لازم تصلحها أنت', confirm: 'إصلاح يحتاج موافقتك', auto: 'إصلاح تلقائي (آمن — ما يغيّر المعنى)' } as Record<Severity, string>,
    nRows: (n: number) => arRows(n), fixHere: 'صلّحها هنا ←', accept: 'اقبل', reject: 'ارفض', view: 'عرض', ignore: 'تجاهل',
    pending: '⏳ بانتظار قرارك', pendingTip: 'إصلاحات تغيّر الأكواد، وأعمدة فيها "x"',
    both: (b: number, n: number) => `${arPlural(b, { zero: 'ولا مشكلة', one: 'مشكلة واحدة', two: 'مشكلتين', few: '{n} مشاكل', many: '{n} مشكلة' })} + ${arPlural(n, { zero: 'ولا قرار', one: 'قرار واحد', two: 'قرارين', few: '{n} قرارات', many: '{n} قرار' })} قبل ما يصير جاهز`,
    nextPending: '⏳ القرار اللي بعده ↓', generated: 'ℹ️ SKU ولّدته الأداة', secInfo: 'للعلم: ما تحتاج قرار',
    infoHint: 'الأداة تولّد SKU لكل منتج ما له SKU — دائماً، بدون قبول أو رفض.',
    acceptedPill: 'قبلته', rejectedPill: 'رفضته', rowWait: 'بانتظار قرارك',
    lockTitle: (n: number) => `⏳ باقي ${arPlural(n, { zero: 'ولا قرار', one: 'قرار واحد', two: 'قرارين', few: '{n} قرارات', many: '{n} قرار' })} في الملخص`, lockHint: 'الملفات تنبني من قراراتك — اللي ما قررت فيه ما ينحسب "مقبول".', toDecisions: 'رجوع للقرارات', pendingLeft: (n: number) => `⏳ باقي ${arPlural(n, { zero: 'ولا قرار', one: 'قرار واحد', two: 'قرارين', few: '{n} قرارات', many: '{n} قرار' })} قبل ما يصير جاهز`, decide: '⏳ قرارك',
    secDecide: 'إصلاحات تغيّر الأكواد — تحتاج موافقتك قبل الرفع',
    decideHint: 'ما فيه شي مقبول افتراضياً هنا: اقبل أو ارفض كل مجموعة (أو صف صف من "عرض"). الرفض يرجّع القيمة الأصلية، ولو هي ما تنرفع يتوقف الشيت.',
    xTitle: '"x" في أعمدة نعم/لا — وش تعني في هذا الملف؟', xHint: 'بعض الملفات تكتب x بمعنى "لا"، وبعضها بمعنى ✓ "نعم". اختر لكل عمود.',
    xCol: 'العمود', xRows: 'عدد الصفوف', xOthers: 'قيم ثانية في نفس العمود', xMeans: 'x تعني', no: 'لا', yes: 'نعم', xSuggest: 'مقترح',
    skipped: (n: number, k: number) => `ℹ️ ${arProducts(k)} من الشيت — تجاهلنا ${arPlural(n, { zero: 'ولا صف', one: 'صف قالب فاضي واحد', two: 'صفّين قالب فاضيين', few: '{n} صفوف قالب فاضية', many: '{n} صف قالب فاضي' })} (ما فيها اسم ولا SKU ولا باركود ولا خيار).`, skippedRows: 'أرقام الصفوف',
    nextWait: (n: number) => `(بعد ${arPlural(n, { zero: 'ولا قرار', one: 'قرار واحد', two: 'قرارين', few: '{n} قرارات', many: '{n} قرار' })})`,
    rejectBlocks: 'رفضت الإصلاح — القيمة الأصلية ما تنرفع: صلّحها بنفسك أو احذف الصف',
    rejectBlocksDup: 'رفضت الإصلاح — كودين متشابهين ما ينرفعون (المنصة ترفض الثاني): صلّح الكود بنفسك أو احذف الصف', toMapping: 'رجوع لربط الأعمدة',
    trimmedHint: 'الجزء المظلّل انحذف — ممكن يكون رقم عبوة أو خيار، ولو كذا يصير للمنتجين نفس الباركود.', applied: 'مطبّق', undo: 'تراجع', empty: '(فاضي)', checking: 'جاري الفحص…', noIssues: 'ما فيه أي مشكلة — الملف نظيف ✓',
    next: 'التالي: الضريبة', backPhase: 'رجوع للتقسيم', backSummary: 'رجوع للملخص', back: 'رجوع',
    row: 'الصف', name: 'اسم المنتج', price: 'السعر', category: 'التصنيف', value: 'القيمة', beforeCol: 'قبل', afterCol: 'بعد',
    del: 'احذف الصف', restore: 'استرجع', fixed: 'صلّح ✓', deleted: 'محذوف', typeHere: 'اكتب هنا…', more: (n: number) => `+ ${arRows(n)} كمان`,
    pickIssue: 'اختر مشكلة', blockHint: 'رواء يرفض الصف كذا — صحّح القيمة هنا أو احذف الصف.',
    confirmHint: 'تقدر تعدّل أي قيمة أو ترفضها لصف واحد.', genHint: 'الرموز المولّدة بالتسلسل وما تتكرر مع أي SKU أو باركود في الملف.',
    noPick: 'ما فيه مشاكل تحتاج تفاصيل.',
    vatTitle: 'الرقم الضريبي للتاجر', inTask: 'في تاسك Zoho', inPlatform: 'في حساب المنصة', inFile: 'عمود الضريبة في الملف',
    notWritten: 'غير مكتوب', notChecked: 'يتفحص بعد الربط بالمنصة (المرحلة 5)', noColumn: 'ما فيه عمود ضريبة',
    fileCounts: (y: number, n: number) => `نعم: ${y} · لا: ${n}`,
    ruleTitle: 'القاعدة', rules: ['رقم ضريبي موجود ← الضريبة S لكل المنتجات (حتى اللي العميل كتب لها "لا")', 'ما فيه رقم ← نسأل العميل، ما نفترض "غير خاضع"', 'الرفع يوقف لين تختار'],
    decisionTitle: 'قرار الضريبة — إلزامي قبل الرفع',
    blocked: 'الرفع موقوف:', blockedWhy: 'ما فيه رقم ضريبي في التاسك ولا في المنصة.',
    ask: 'أسأل العميل', askHint: 'تنضاف ملاحظة في التاسك لصاحبه + FLAG. الملف يتحفظ جاهز وينتظر الرد.',
    vat: 'عنده رقم ضريبي', vatHint: '15 رقم يبدأ وينتهي بـ 3 · الضريبة = S', vatBad: 'الرقم لازم 15 رقم يبدأ وينتهي بـ 3',
    oos: 'غير خاضع للضريبة', oosHint: 'VATEX-SA-OOS — بس لو العميل أكّد.',
    note: 'الملاحظة اللي بتنضاف للتاسك:', copy: 'انسخ', copied: 'انسخت الملاحظة',
    found: (v: string, src: string) => `رقم ضريبي ${src}: ${v} ← كل المنتجات S`, fromTask: 'من التاسك', fromPlatform: 'من المنصة',
    status: { ready: 'الضريبة جاهزة ✓', 'no-decision': 'اختر قرار الضريبة', 'invalid-vat': 'الرقم الضريبي غير صحيح', 'waiting-customer': 'بانتظار رد العميل — الرفع موقوف', 'oos-choice': '⏳ اختر ضريبة منتجات "خارج النطاق"' },
    oosTitle: (n: number) => `⏳ منتجات العميل كاتب لها "خارج النطاق" صراحة (${n.toLocaleString('en')})`,
    oosExplain: 'التاجر عنده رقم ضريبي، بس العميل كتب على هذي المنتجات "خارج النطاق" (VATEX-SA-OOS) بالاسم. ما فيه اختيار افتراضي.',
    oosKeep: 'خارج النطاق زي ما كتب العميل', oosKeepHint: 'VATEX-SA-OOS لهذي المنتجات بس، والباقي S.',
    oosS: 'خاضعة S مثل باقي المنتجات', oosSHint: 'نتجاهل اللي كتبه العميل، لأن التاجر مسجّل.', taxCol: 'عمود الضريبة',
    nextPhase: 'التالي: الملفات الناتجة',
  },
  en: {
    tabA: 'A. Check summary', tabB: 'B. Issue details', tabC: 'C. Tax',
    rows: 'rows checked', auto: 'automatic fixes (safe)', confirm: 'fixes that need your OK', block: 'you must fix — upload blocked',
    readiness: 'File readiness', left: (n: number) => `${enCount(n, 'issue')} left before the file is ready`, ready: 'File ready ✓',
    byType: 'Issues by type', acceptSafe: 'Accept all safe', report: 'Excel report',
    sec: { block: 'You must fix', confirm: 'Fixes that need your OK', auto: 'Automatic fixes (safe — meaning unchanged)' } as Record<Severity, string>,
    nRows: (n: number) => enCount(n, 'row'), fixHere: 'Fix here →', accept: 'Accept', reject: 'Reject', view: 'View', ignore: 'Ignore',
    pending: '⏳ Waiting for your decision', pendingTip: 'Fixes that change codes, and columns with "x"',
    both: (b: number, n: number) => `${enCount(b, 'issue')} + ${enCount(n, 'decision')} left before the file is ready`,
    nextPending: '⏳ Next decision ↓', generated: 'ℹ️ SKUs the tool generated', secInfo: 'For information: nothing to decide',
    infoHint: 'The tool generates a SKU for every product without one — always, no accept or reject.',
    acceptedPill: 'Accepted', rejectedPill: 'Rejected', rowWait: 'Waiting for you',
    lockTitle: (n: number) => `⏳ ${enCount(n, 'decision')} left in the summary`, lockHint: 'The files are built from your decisions — nothing undecided counts as "accepted".', toDecisions: 'Back to the decisions', pendingLeft: (n: number) => `⏳ ${enCount(n, 'decision')} left before it is ready`, decide: '⏳ Decide',
    secDecide: 'Fixes that change codes — need your approval before upload',
    decideHint: 'Nothing here is accepted for you: accept or reject each group (or row by row under "View"). Rejecting restores the original; if that cannot be uploaded, the sheet stops.',
    xTitle: '"x" in yes/no columns — what does it mean in this file?', xHint: 'Some files write x for "no", others for ✓ "yes". Pick for each column.',
    xCol: 'Column', xRows: 'Rows', xOthers: 'Other values in the column', xMeans: 'x means', no: 'No', yes: 'Yes', xSuggest: 'suggested',
    skipped: (n: number, k: number) => `ℹ️ ${enCount(k, 'product')} in the sheet — ${enCount(n, 'empty template row')} left out (no name, SKU, barcode or option).`, skippedRows: 'Row numbers',
    nextWait: (n: number) => `(after ${enCount(n, 'decision')})`,
    rejectBlocks: 'Fix rejected — the original value cannot be uploaded: correct it yourself or delete the row',
    rejectBlocksDup: 'Fix rejected — two products with one code do not upload (the platform rejects the second): correct it yourself or delete the row', toMapping: 'Back to column mapping',
    trimmedHint: 'The highlighted part was removed — it may be a pack or option number; if so, both products end up with the same barcode.', applied: 'Applied', undo: 'Undo', empty: '(empty)', checking: 'Checking…', noIssues: 'No issues — the file is clean ✓',
    next: 'Next: tax', backPhase: 'Back to grouping', backSummary: 'Back to summary', back: 'Back',
    row: 'Row', name: 'Product name', price: 'Price', category: 'Category', value: 'Value', beforeCol: 'Before', afterCol: 'After',
    del: 'Delete row', restore: 'Restore', fixed: 'Fixed ✓', deleted: 'Deleted', typeHere: 'Type here…', more: (n: number) => `+ ${n} more ${n === 1 ? 'row' : 'rows'}`,
    pickIssue: 'Pick an issue', blockHint: 'Rewaa rejects this row — correct the value here or delete the row.',
    confirmHint: 'You can edit any value, or reject it for one row.', genHint: 'Generated codes are sequential and never repeat a SKU or barcode in the file.',
    noPick: 'No issues need details.',
    vatTitle: "Merchant's VAT number", inTask: 'On the Zoho task', inPlatform: 'On the platform account', inFile: 'Tax column in the file',
    notWritten: 'not written', notChecked: 'checked after connecting to the platform (phase 5)', noColumn: 'no tax column',
    fileCounts: (y: number, n: number) => `yes: ${y} · no: ${n}`,
    ruleTitle: 'The rule', rules: ['VAT number found → tax S for every product (even those the client marked "no")', 'No number → ask the customer; never assume "not subject"', 'Upload waits until you choose'],
    decisionTitle: 'Tax decision — required before upload',
    blocked: 'Upload blocked:', blockedWhy: 'no VAT number on the task or the platform.',
    ask: 'Ask the customer', askHint: 'A note is added to the task for its owner + FLAG. The file is kept ready until they reply.',
    vat: 'Has a VAT number', vatHint: '15 digits, starting and ending with 3 · tax = S', vatBad: 'Must be 15 digits starting and ending with 3',
    oos: 'Not subject to tax', oosHint: 'VATEX-SA-OOS — only if the customer confirmed.',
    note: 'The note added to the task:', copy: 'Copy', copied: 'Note copied',
    found: (v: string, src: string) => `VAT number ${src}: ${v} → every product S`, fromTask: 'from the task', fromPlatform: 'from the platform',
    status: { ready: 'Tax ready ✓', 'no-decision': 'Choose the tax decision', 'invalid-vat': 'Invalid VAT number', 'waiting-customer': 'Waiting for the customer — upload blocked', 'oos-choice': '⏳ Choose the tax for "out of scope" products' },
    oosTitle: (n: number) => `⏳ Products the client marked "out of scope" by name (${n.toLocaleString('en')})`,
    oosExplain: 'The merchant has a VAT number, but the client wrote "out of scope" (VATEX-SA-OOS) on these products. There is no default.',
    oosKeep: 'Out of scope, as the client wrote', oosKeepHint: 'VATEX-SA-OOS for these products only; the rest S.',
    oosS: 'S, like the other products', oosSHint: 'Ignore what the client wrote: the merchant is registered.', taxCol: 'Tax column',
    nextPhase: 'Next: output files',
  },
};

const ICON: Record<Severity, React.ReactNode> = {
  block: <XCircle size={18} className="text-red-600" />,
  confirm: <AlertTriangle size={18} className="text-amber-600" />,
  auto: <CheckCircle2 size={18} className="text-emerald-600" />,
};
const ICON_BG: Record<Severity, string> = { block: 'bg-red-50', confirm: 'bg-amber-50', auto: 'bg-emerald-50' };
const INFO_ICON = <Info size={18} className="text-blue-600" />;
const SAMPLE_COUNT = 3;
const TABLE_LIMIT = 200;

const ReviewStep: React.FC<Props> = (p) => {
  const t = T[p.lang];
  const [tab, setTab] = useState<'a' | 'b' | 'c'>(p.initialTab ?? 'a');
  const [pick, setPick] = useState<RuleId | ''>('');
  const [run, setRun] = useState<CheckRun | null>(null);
  const { edits, decisions, touched } = p.review;

  // Re-check whenever the sheet, the mapping or an edit changes.
  useEffect(() => {
    let alive = true;
    runChecks({ rows: p.rows, headers: p.headers, fields: p.fields, variableRows: p.variableRows, knownSkus: p.knownSkus }, edits)
      .then((r) => { if (alive) { setRun(r); p.onRun?.(r); } })
      .catch((e: Error) => p.addLog(`Checks: ${e.message}`, 'error'));
    return () => { alive = false; };
    // addLog is a fresh function every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.rows, p.headers, p.fields, p.variableRows, p.knownSkus, edits]);

  // --- Phase 7: fixes learned from earlier uploads, put in the edits once ------------
  const learning = useLearning();
  const lfixes = useMemo(() => learnedFixes(p.rows, p.fields, learning, p.client ?? ''), [p.rows, p.fields, learning, p.client]);
  const lstate = p.review.learned ?? { applied: false, off: [], asked: [] };
  const fixValue = (f: LearnedFix) => (f.fix.kind === 'set' ? (f.fix.value === null ? '' : String(f.fix.value)) : f.fix.kind === 'ask' ? (f.fix.suggestion ?? '') : '');
  /** The edits with one rule's fixes added (on) or taken out (off). */
  const withRule = (base: ReviewEdits, ruleIds: ReadonlySet<string>, on: boolean): ReviewEdits => {
    const cells = { ...base.cells };
    let deleted = [...base.deleted];
    for (const f of lfixes) {
      if (!ruleIds.has(f.ruleId)) continue;
      const k = cellKey(f.row, f.col);
      if (f.fix.kind === 'ask' && f.fix.suggestion === undefined) continue;
      if (f.fix.kind === 'skip') deleted = on ? [...new Set([...deleted, f.row])] : deleted.filter((r) => r !== f.row);
      else if (on) { if (!(k in cells)) cells[k] = fixValue(f); }
      else if (cells[k] === fixValue(f)) delete cells[k];
    }
    return { cells, deleted };
  };
  useEffect(() => {
    if (lstate.applied) return;
    const ids = new Set(lfixes.filter((f) => f.fix.kind !== 'ask').map((f) => f.ruleId));
    const byRule: Record<string, number> = {};
    for (const f of lfixes) if (f.fix.kind !== 'ask') byRule[f.ruleId] = (byRule[f.ruleId] ?? 0) + 1;
    p.onReview({ ...p.review, edits: withRule(edits, ids, true), learned: { applied: true, off: [], asked: [] } });
    if (Object.keys(byRule).length) updateLearning((s) => countFixed(s, byRule));
    // Once per sheet: later changes to the rules show in the card, the edits stay the user's.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lstate.applied]);
  const learnedGroups: LearnedGroup[] = useMemo(() => {
    const by = new Map<string, LearnedGroup>();
    for (const f of lfixes) {
      if (lstate.asked.includes(f.ruleId)) continue;
      const rule = learning.rules.find((r) => r.id === f.ruleId);
      if (!rule) continue;
      const g = by.get(f.ruleId) ?? { rule, fixes: [], on: !lstate.off.includes(f.ruleId) };
      g.fixes.push(f);
      by.set(f.ruleId, g);
    }
    return [...by.values()];
  }, [lfixes, learning, lstate.off, lstate.asked]);
  const toggleLearned = (ruleId: string, on: boolean) => p.onReview({
    ...p.review, edits: withRule(edits, new Set([ruleId]), on),
    learned: { ...lstate, applied: true, off: on ? lstate.off.filter((x) => x !== ruleId) : [...lstate.off, ruleId] },
  });
  const answerAsk = (ruleId: string, apply: boolean) => p.onReview({
    ...p.review, edits: apply ? withRule(edits, new Set([ruleId]), true) : edits,
    learned: { ...lstate, applied: true, asked: [...lstate.asked, ruleId] },
  });

  const groups = useMemo(() => (run ? groupFindings(run) : []), [run]);
  const ready = readiness(groups, p.rows.length, edits, decisions);

  const taxCols = useMemo(() => [...(p.fields.tax ?? []), ...(p.fields.taxable ?? [])], [p.fields]);
  // The user's edits and deleted rows count: a deleted "out of scope" row asks nothing.
  const marks = useMemo(() => taxMarks(p.rows, taxCols, edits), [p.rows, taxCols, edits]);
  const taxSummary = useMemo(() => summarizeTaxColumn(p.rows, taxCols, edits), [p.rows, taxCols, edits]);
  const sources = p.vatSources ?? {};
  const found = knownVat(sources);
  const taxDecision: TaxDecision | undefined = p.tax.decision?.kind === 'vat' ? { kind: 'vat', number: p.tax.typed } : p.tax.decision;
  const plan = planTax({ sources, decision: taxDecision, marks, explicitOos: p.tax.explicitOos, lang: p.lang });
  const oosRows = useMemo(() => marks.map((m, r) => (m === 'OOS' ? r : -1)).filter((r) => r >= 0), [marks]);

  const excelRow = (r: number) => (p.sourceRows[r] ?? r) + 1;
  // The behavior log keeps the "out of scope" question even when it is never answered.
  const asked = plan.blocked === 'oos-choice' || !!plan.explicitOos;
  const onTaxSeen = p.onTaxSeen;
  useEffect(() => {
    onTaxSeen?.({ registered: !!plan.vat, oosRows: asked ? oosRows.length : 0, chosen: asked ? p.tax.explicitOos : undefined });
  }, [plan.vat, asked, oosRows.length, p.tax.explicitOos]); // eslint-disable-line react-hooks/exhaustive-deps
  const col = (f: string) => p.fields[f]?.[0];
  const show = (v: unknown) => (cellText(v) === '' ? t.empty : cellText(v));

  // --- State updates ---------------------------------------------------------
  const setRule = (rule: RuleId, d: Decision) => {
    const rows = Object.fromEntries(Object.entries(decisions.rows).filter(([k]) => !k.startsWith(`${rule}:`)));
    p.onReview({ ...p.review, decisions: { rules: { ...decisions.rules, [rule]: d }, rows } });
  };
  const setRow = (rule: RuleId, r: number, d: Decision) =>
    p.onReview({ ...p.review, decisions: { ...decisions, rows: { ...decisions.rows, [`${rule}:${r}`]: d } } });
  // "Accept all safe" resets the optional fixes; explicit decisions on codes stay the user's.
  const acceptSafe = () => p.onReview({
    ...p.review,
    decisions: {
      rules: Object.fromEntries(Object.entries(decisions.rules).filter(([k]) => NEEDS_DECISION.has(k as RuleId))),
      rows: Object.fromEntries(Object.entries(decisions.rows).filter(([k]) => NEEDS_DECISION.has(k.slice(0, k.lastIndexOf(':')) as RuleId))),
    },
  });
  // --- "x" in yes/no columns: the user picks what it means, per column (written as edits).
  const xColumns = useMemo(() => {
    const deleted = new Set(edits.deleted);
    const out: { col: number; header: string; rows: number[]; yes: number; no: number; choice: 'no' | 'yes' | null }[] = [];
    for (const f of FIELDS) {
      if (f.type !== 'boolean') continue;
      for (const c of p.fields[f.key] ?? []) {
        const rows: number[] = []; let yes = 0; let no = 0;
        p.rows.forEach((row, r) => {
          if (deleted.has(r)) return;
          if (isBooleanX(row[c])) rows.push(r);
          else { const b = normalizeBoolean(row[c]); if (b === 'yes') yes++; else if (b === 'no') no++; }
        });
        if (!rows.length) continue;
        const picked = rows.map((r) => edits.cells[cellKey(r, c)]);
        const choice = picked.every((v) => v === 'no') ? 'no' : picked.every((v) => v === 'yes') ? 'yes' : null;
        out.push({ col: c, header: p.headers[c] ?? '', rows, yes, no, choice });
      }
    }
    return out;
  }, [p.rows, p.fields, p.headers, edits]);
  const pickX = (col: number, rows: number[], v: 'no' | 'yes') => {
    const cells = { ...edits.cells };
    for (const r of rows) cells[cellKey(r, col)] = v;
    p.onReview({ ...p.review, edits: { ...edits, cells } });
  };
  const touch = (rule: RuleId, r: number) => {
    const list = touched[rule] ?? [];
    return list.includes(r) ? touched : { ...touched, [rule]: [...list, r] };
  };
  const editCell = (rule: RuleId, r: number, c: number, value: string, shown: string) => {
    if (value === shown) return;
    const original = cellText(p.rows[r]?.[c]);
    const cells = { ...edits.cells };
    if (value === original) delete cells[cellKey(r, c)];
    else cells[cellKey(r, c)] = value;
    p.onReview({ ...p.review, edits: { ...edits, cells }, touched: touch(rule, r) });
  };
  const setDeleted = (rule: RuleId, r: number, del: boolean) => {
    const deleted = del ? [...edits.deleted, r] : edits.deleted.filter((x) => x !== r);
    p.onReview({ ...p.review, edits: { ...edits, deleted }, touched: touch(rule, r) });
  };

  const downloadReport = () => {
    if (!run) return;
    const ws = XLSX.utils.aoa_to_sheet(issueReport(run, groups, p.headers, decisions, p.lang, excelRow));
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, p.lang === 'ar' ? 'المشاكل' : 'Issues');
    XLSX.writeFile(wb, `Issues_${p.fileName.replace(/\.[^.]+$/, '')}.xlsx`);
  };

  const Arrow = p.lang === 'ar' ? ArrowLeft : ArrowRight;
  const BackArrow = p.lang === 'ar' ? ArrowRight : ArrowLeft;
  const pickable = groups.filter((g) => g.severity === 'block' || (g.severity === 'confirm' && (g.changes || NEEDS_DECISION.has(g.rule))) || GENERATED_INFO.has(g.rule));
  const generated = groups.filter((g) => GENERATED_INFO.has(g.rule)).reduce((n, g) => n + g.findings.length, 0);
  /** Scrolls to the first group (or the "x" card) still waiting for a decision. */
  const nextPending = () => {
    const g = groups.find((x) => x.rule !== 'boolean-x' && x.findings.some((f) => isPending(decisions, f.rule, f.rowIndex)));
    const el = document.querySelector(g ? `[data-testid="issue-group-${g.rule}"]` : '[data-testid="x-card"]');
    el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    (el as HTMLElement | null)?.focus?.();
  };
  const activeRule: RuleId | '' = pick && (pickable.some((g) => g.rule === pick) || touched[pick]?.length) ? pick : (pickable[0]?.rule ?? '');

  return (
    <div className="space-y-4" data-testid="review-step">
      <div className="flex gap-2 flex-wrap items-center justify-between">
        <div className="flex gap-2 flex-wrap">
          {(['a', 'b', 'c'] as const).map((k) => (
            <button key={k} onClick={() => setTab(k)} data-testid={`review-tab-${k}`} disabled={k === 'c' && ready.pending > 0}
              title={k === 'c' && ready.pending > 0 ? t.lockTitle(ready.pending) : undefined}
              className={`px-4 py-2 rounded-lg text-sm font-semibold border disabled:opacity-50 disabled:cursor-not-allowed ${tab === k ? 'bg-indigo-600 text-white border-indigo-600' : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'}`}>
              {k === 'c' && ready.pending > 0 ? '🔒 ' : ''}{k === 'a' ? t.tabA : k === 'b' ? t.tabB : t.tabC}
            </button>
          ))}
        </div>
        {p.sheetPicker}
      </div>

      {!run && <div className="bg-white rounded-xl border border-slate-200 p-6 text-center text-slate-500">{t.checking}</div>}

      {/* ===== A: summary ===== */}
      {run && tab === 'a' && (
        <div className="space-y-4">
          <div className={`grid grid-cols-2 sm:grid-cols-3 ${generated ? 'md:grid-cols-6' : 'md:grid-cols-5'} gap-3`} data-testid="review-kpis">
            <Kpi n={ready.rows} l={t.rows} />
            <Kpi n={ready.auto - generated} l={t.auto} tone="text-emerald-700" />
            {generated > 0 && <Kpi n={generated} l={t.generated} tone="text-blue-700" />}
            <Kpi n={ready.confirm - ready.pending} l={t.confirm} tone="text-amber-700" />
            <div className={`rounded-xl p-3 ${ready.pending ? 'border-2 border-dashed border-amber-400 bg-amber-50/40' : 'bg-white border border-slate-200'}`} data-testid="kpi-pending">
              <div className="text-2xl font-bold text-amber-700">{ready.pending}</div>
              <div className="text-xs text-slate-500" title={t.pendingTip}>{t.pending}</div>
            </div>
            <Kpi n={ready.block} l={t.block} tone="text-red-700" />
          </div>
          {!!p.skippedRows?.length && (
            <div className="text-sm text-slate-600" data-testid="review-skipped">
              {t.skipped(p.skippedRows.length, p.rows.length)}{' '}
              <details className="inline"><summary className="inline cursor-pointer text-indigo-700 underline">{t.skippedRows}</summary>
                <span className="block text-xs text-slate-500 mt-1 break-words" dir="ltr">{p.skippedRows.slice(0, 300).join(', ')}{p.skippedRows.length > 300 ? ' …' : ''}</span></details>
            </div>
          )}
          <div className="bg-white rounded-xl border border-slate-200 p-4">
            <div className="flex justify-between items-center mb-2 text-sm">
              <b>{t.readiness}</b>
              <span className="flex items-center gap-3">
                <span className={ready.ready ? 'text-emerald-700 font-semibold' : 'text-slate-500'} data-testid="readiness">{ready.ready ? t.ready : ready.block && ready.pending ? t.both(ready.block, ready.pending) : ready.block ? t.left(ready.block) : t.pendingLeft(ready.pending)}</span>
                {ready.pending > 0 && <button onClick={nextPending} className="bg-indigo-600 text-white rounded-md px-3 py-1 text-xs font-semibold" data-testid="next-pending">{t.nextPending}</button>}
              </span>
            </div>
            <ReadinessBar block={ready.block} pending={ready.pending} confirm={ready.confirm - ready.pending} total={Math.max(ready.rows, 1)} />
          </div>

          <LearnedCard lang={p.lang} groups={learnedGroups} onToggle={toggleLearned}
            onApplyAsk={(id) => answerAsk(id, true)} onKeepAsk={(id) => answerAsk(id, false)} />

          <div className="bg-white rounded-xl border border-slate-200 p-4">
            <div className="flex justify-between items-center mb-3 flex-wrap gap-2">
              <h3 className="font-semibold">{t.byType}</h3>
              <div className="flex gap-2">
                <button onClick={acceptSafe} data-testid="accept-all-safe" className="border border-slate-200 rounded-md px-3 py-1.5 text-sm font-semibold hover:bg-slate-50">{t.acceptSafe}</button>
                <button onClick={downloadReport} data-testid="review-report" className="border border-slate-200 rounded-md px-3 py-1.5 text-sm font-semibold hover:bg-slate-50 flex items-center gap-1"><Download size={14} /> {t.report}</button>
              </div>
            </div>
            {groups.length === 0 && <div className="text-emerald-700 font-semibold p-3" data-testid="no-issues">{t.noIssues}</div>}
            {(['block', 'decide', 'confirm', 'info', 'auto'] as const).map((sev) => {
              const list = groups.filter((g) => g.rule !== 'boolean-x' && (sev === 'decide' ? NEEDS_DECISION.has(g.rule)
                : sev === 'info' ? GENERATED_INFO.has(g.rule)
                : g.severity === sev && !NEEDS_DECISION.has(g.rule) && !GENERATED_INFO.has(g.rule)));
              if (!list.length) return null;
              return (
                <div key={sev} className="mb-2" data-testid={`section-${sev}`}>
                  {sev === 'decide'
                    ? <h4 className="text-sm font-semibold text-amber-800 my-2">⏳ {t.secDecide}</h4>
                    : sev === 'info'
                      ? <h4 className="text-sm font-semibold text-blue-800 my-2">ℹ️ {t.secInfo}</h4>
                      : <div className="text-xs font-bold text-slate-500 my-2 flex items-center gap-1">{sev === 'block' ? '⛔' : sev === 'confirm' ? '⚠' : '✓'} {t.sec[sev]}</div>}
                  {sev === 'decide' && <div className="text-xs text-slate-500 mb-2">{t.decideHint}</div>}
                  {sev === 'info' && <div className="text-xs text-slate-500 mb-2">{t.infoHint}</div>}
                  {list.map((g) => (
                    <GroupRow key={g.rule} g={g} run={run} t={t} lang={p.lang} decisions={decisions} show={show}
                      onDecide={(d) => setRule(g.rule, d)}
                      onOpen={() => { setPick(g.rule); setTab('b'); }} onMapping={p.onMapping ?? p.onBack} />
                  ))}
                </div>
              );
            })}
          </div>
          {xColumns.length > 0 && (
            <div className="bg-white rounded-xl border border-slate-200 p-4" data-testid="x-card">
              <h3 className="font-semibold">{xColumns.some((x) => x.choice === null) ? '⏳ ' : ''}{t.xTitle}</h3>
              <div className="text-xs text-slate-500 mb-2">{t.xHint}</div>
              <table className="w-full text-sm">
                <thead><tr className="text-slate-500 bg-slate-50"><th className="text-start p-2">{t.xCol}</th><th className="text-start p-2">{t.xRows}</th><th className="text-start p-2">{t.xOthers}</th><th className="text-start p-2">{t.xMeans}</th></tr></thead>
                <tbody>
                  {xColumns.map((x) => {
                    const suggest = x.choice === null && x.yes > 0 && x.no === 0 ? 'no' : x.choice === null && x.no > 0 && x.yes === 0 ? 'yes' : null;
                    return (
                      <tr key={x.col} className="border-t border-slate-100" data-testid={`x-col-${x.col}`}>
                        <td className="p-2">{x.header}</td>
                        <td className="p-2">{x.rows.length}</td>
                        <td className="p-2 text-slate-500">{x.yes || x.no ? [x.yes ? `${t.yes} (${x.yes})` : '', x.no ? `${t.no} (${x.no})` : ''].filter(Boolean).join(' · ') : '—'}</td>
                        <td className="p-2">
                          <div className="inline-flex border border-slate-200 rounded-lg overflow-hidden text-xs font-semibold">
                            {x.choice === null && <span className="px-3 py-1.5 text-amber-700">⏳</span>}
                            {(['no', 'yes'] as const).map((v) => (
                              <button key={v} onClick={() => pickX(x.col, x.rows, v)} data-testid={`x-${x.col}-${v}`} aria-pressed={x.choice === v}
                                className={`px-3 py-1.5 ${x.choice === v ? 'bg-indigo-600 text-white' : suggest === v ? 'bg-amber-50 text-amber-900 ring-1 ring-inset ring-amber-400' : 'bg-white text-slate-700'}`}>
                                {x.choice === v ? '✓ ' : ''}{v === 'no' ? t.no : t.yes}{suggest === v ? ` (${t.xSuggest})` : ''}</button>
                            ))}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          <div className="flex justify-between">
            <button onClick={p.onBack} className="border border-slate-200 bg-white px-4 py-2 rounded-lg flex items-center gap-2"><BackArrow size={16} /> {t.backPhase}</button>
            <button onClick={() => setTab('c')} disabled={ready.pending > 0} className="bg-indigo-600 disabled:bg-indigo-300 text-white font-semibold px-5 py-2 rounded-lg flex items-center gap-2" data-testid="review-next">{t.next} {ready.pending > 0 && t.nextWait(ready.pending)} <Arrow size={16} /></button>
          </div>
        </div>
      )}

      {/* ===== B: issue details ===== */}
      {run && tab === 'b' && (() => {
        const g = groups.find((x) => x.rule === activeRule);
        const rule = activeRule;
        const options = [...pickable.map((x) => x.rule), ...Object.keys(touched).filter((k) => touched[k].length && !pickable.some((x) => x.rule === k)) as RuleId[]];
        const findingRows = g ? g.rows : [];
        const rowsShown = rule ? [...new Set([...findingRows, ...(touched[rule] ?? [])])].sort((a, b) => a - b) : [];
        const severity = rule ? RULES[rule].severity : 'block';
        const issueCol = (r: number) => g?.findings.find((f) => f.rowIndex === r)?.colIndex;
        const nameCol = col('name');
        const firstCol = g?.findings[0]?.colIndex;
        return (
          <div className="space-y-4">
            {!rule ? (
              <div className="bg-white rounded-xl border border-slate-200 p-6 text-slate-500">{t.noPick}</div>
            ) : (
              <div className="bg-white rounded-xl border border-slate-200 p-4">
                <div className="flex justify-between items-start flex-wrap gap-2 mb-3">
                  <div>
                    <h3 className="font-semibold flex items-center gap-2">{GENERATED_INFO.has(rule) ? INFO_ICON : ICON[severity]} {RULES[rule][p.lang]} — {t.nRows(findingRows.length)}</h3>
                    <div className="text-sm text-slate-500 mt-1">{severity === 'block' ? t.blockHint : GENERATED_INFO.has(rule) ? t.infoHint : rule === 'pack-sku-missing' ? t.genHint : t.confirmHint}</div>
                  </div>
                  <select className="border border-slate-200 rounded-md px-2 py-1.5 text-sm" value={rule} onChange={(e) => setPick(e.target.value as RuleId)} data-testid="issue-picker" aria-label={t.pickIssue}>
                    {options.map((r) => <option key={r} value={r}>{RULES[r][p.lang]} ({groups.find((x) => x.rule === r)?.rows.length ?? 0})</option>)}
                  </select>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="text-slate-500 bg-slate-50">
                        <th className="text-start p-2">{t.row}</th>
                        <th className="text-start p-2">{t.name}</th>
                        {severity === 'block'
                          ? <th className="text-start p-2">{firstCol !== undefined && firstCol < p.headers.length ? p.headers[firstCol] : t.value}</th>
                          : <><th className="text-start p-2">{t.beforeCol}</th><th className="text-start p-2">{t.afterCol}</th></>}
                        <th className="text-start p-2">SKU</th>
                        <th className="text-start p-2">{t.price}</th>
                        <th className="text-start p-2">{t.category}</th>
                        <th className="p-2" />
                      </tr>
                    </thead>
                    <tbody>
                      {rowsShown.slice(0, TABLE_LIMIT).map((r) => {
                        const isDeleted = edits.deleted.includes(r);
                        const open = findingRows.includes(r) && !isDeleted;
                        const c = issueCol(r) ?? firstCol ?? nameCol ?? 0;
                        const editable = c < p.headers.length;
                        const out = run.result.rows[r] ?? [];
                        const shown = cellText(open ? out[c] : run.input[r]?.[c]);
                        const waitRow = open && isPending(decisions, rule, r);
                        const tone = isDeleted ? 'bg-slate-50 text-slate-400 line-through' : open && severity === 'block' ? 'bg-red-50/60' : !open ? 'bg-emerald-50/60' : waitRow ? 'bg-amber-50/50' : '';
                        const value = (cc: number | undefined) => (cc === undefined ? '' : cellText(out[cc]));
                        return (
                          <tr key={r} className={`border-t border-slate-100 ${tone}`} data-testid={`issue-row-${r}`}>
                            <td className="p-2">{excelRow(r)}</td>
                            <td className="p-2 max-w-[220px] truncate">{c === nameCol && severity === 'block' ? '—' : value(nameCol)}</td>
                            {severity !== 'block' && <td className="p-2 font-mono text-xs text-slate-500">{show(run.input[r]?.[c])}</td>}
                            <td className="p-2">
                              {editable && !isDeleted ? (
                                <input key={`${r}:${c}:${shown}`} defaultValue={shown} placeholder={t.typeHere} aria-label={`${p.headers[c] ?? ''} — ${t.row} ${excelRow(r)}`} data-testid={`edit-${r}-${c}`}
                                  className="border border-slate-200 rounded-md px-2 py-1 w-full min-w-[140px] bg-white"
                                  onBlur={(e) => editCell(rule, r, c, e.target.value.trim(), shown)}
                                  onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }} />
                              ) : <span>{show(out[c])}</span>}
                            </td>
                            <td className="p-2 font-mono text-xs">{c === col('sku') ? '' : value(col('sku'))}</td>
                            <td className="p-2">{value(col('retail_price'))}</td>
                            <td className="p-2">{value(col('category'))}</td>
                            <td className="p-2 whitespace-nowrap">
                              {isDeleted ? (
                                <button onClick={() => setDeleted(rule, r, false)} className="text-xs border border-slate-200 rounded px-2 py-1 bg-white flex items-center gap-1 no-underline" data-testid={`restore-${r}`}><RotateCcw size={12} /> {t.restore}</button>
                              ) : !open ? (
                                <span className="text-emerald-700 font-semibold text-xs">{t.fixed}</span>
                              ) : severity === 'block' ? (
                                <button onClick={() => setDeleted(rule, r, true)} className="text-xs border border-slate-200 rounded px-2 py-1 bg-white flex items-center gap-1" data-testid={`delete-${r}`}><Trash2 size={12} /> {t.del}</button>
                              ) : GENERATED_INFO.has(rule) ? (
                                <span className="text-blue-700 text-xs">ℹ️</span>
                              ) : (
                                <div className="inline-flex border border-slate-200 rounded-md overflow-hidden text-xs font-semibold" role="group">
                                  {waitRow && <span className="px-2 py-1 bg-amber-50 text-amber-700" title={t.rowWait} data-testid={`wait-${r}`}>⏳</span>}
                                  <button onClick={() => setRow(rule, r, 'accept')} aria-pressed={!waitRow && decisionFor(decisions, rule, r) === 'accept'} data-testid={`accept-${r}`}
                                    className={`px-2 py-1 ${!waitRow && decisionFor(decisions, rule, r) === 'accept' ? 'bg-emerald-600 text-white' : 'bg-white text-slate-600'}`}>{!waitRow && decisionFor(decisions, rule, r) === 'accept' ? '✓ ' : ''}{t.accept}</button>
                                  <button onClick={() => setRow(rule, r, 'reject')} aria-pressed={!waitRow && decisionFor(decisions, rule, r) === 'reject'} data-testid={`reject-${r}`}
                                    className={`px-2 py-1 ${!waitRow && decisionFor(decisions, rule, r) === 'reject' ? 'bg-red-600 text-white' : 'bg-white text-slate-600'}`}>{!waitRow && decisionFor(decisions, rule, r) === 'reject' ? '✗ ' : ''}{t.reject}</button>
                                </div>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
                {rowsShown.length > TABLE_LIMIT && <div className="text-sm text-slate-500 mt-2">{t.more(rowsShown.length - TABLE_LIMIT)}</div>}
              </div>
            )}
            <div className="flex justify-between">
              <button onClick={() => setTab('a')} className="border border-slate-200 bg-white px-4 py-2 rounded-lg flex items-center gap-2"><BackArrow size={16} /> {t.backSummary}</button>
            </div>
          </div>
        );
      })()}

      {/* ===== C: tax ===== */}
      {run && tab === 'c' && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="bg-white rounded-xl border border-slate-200 p-4">
              <h3 className="font-semibold mb-2">{t.vatTitle}</h3>
              <table className="w-full text-sm"><tbody>
                <tr className="border-b border-slate-100"><td className="py-2 text-slate-600">{t.inTask}</td><td><Pill ok={isValidVatNumber(sources.task)}>{isValidVatNumber(sources.task) ? sources.task : t.notWritten}</Pill></td></tr>
                <tr className="border-b border-slate-100"><td className="py-2 text-slate-600">{t.inPlatform}</td><td>{sources.platform === undefined ? <span className="text-xs text-slate-500">{t.notChecked}</span> : <Pill ok={isValidVatNumber(sources.platform)}>{isValidVatNumber(sources.platform) ? sources.platform : t.notWritten}</Pill>}</td></tr>
                <tr><td className="py-2 text-slate-600">{t.inFile}</td><td data-testid="tax-file-summary">{taxSummary.hasColumn
                  ? <span className="text-xs font-semibold px-2 py-0.5 rounded-full bg-blue-50 text-blue-700">{t.fileCounts(taxSummary.counts.yes + taxSummary.counts.S, taxSummary.counts.no + taxSummary.counts.OOS)}</span>
                  : <span className="text-xs text-slate-500">{t.noColumn}</span>}</td></tr>
              </tbody></table>
            </div>
            <div className="bg-white rounded-xl border border-slate-200 p-4">
              <h3 className="font-semibold mb-2">{t.ruleTitle}</h3>
              <ul className="text-sm text-slate-600 list-disc ps-5 space-y-1">{t.rules.map((x) => <li key={x}>{x}</li>)}</ul>
            </div>
          </div>

          <div className="bg-white rounded-xl border border-slate-200 p-4 space-y-3">
            <h3 className="font-semibold">{t.decisionTitle}</h3>
            {found ? (
              <div className="bg-emerald-50 border border-emerald-200 rounded-lg p-3 text-sm text-emerald-800" data-testid="tax-found">
                ✓ {t.found(found, plan.from === 'task' ? t.fromTask : t.fromPlatform)}
              </div>
            ) : (
              <>
                <div className="bg-red-50 border border-red-200 rounded-lg p-3 text-sm text-red-800">⛔ <b>{t.blocked}</b> {t.blockedWhy}</div>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                  <Choice on={p.tax.decision?.kind === 'ask'} onPick={() => p.onTax({ ...p.tax, decision: { kind: 'ask' } })} title={t.ask} hint={t.askHint} id="ask" />
                  <Choice on={p.tax.decision?.kind === 'vat'} onPick={() => p.onTax({ ...p.tax, decision: { kind: 'vat', number: p.tax.typed } })} title={t.vat} id="vat"
                    hint={<>
                      <input value={p.tax.typed} placeholder="3xxxxxxxxxxxxx3" inputMode="numeric" aria-label={t.vat} data-testid="vat-input"
                        onClick={(e) => e.stopPropagation()}
                        onChange={(e) => p.onTax({ ...p.tax, typed: e.target.value, decision: { kind: 'vat', number: e.target.value } })}
                        className="border border-slate-200 rounded-md px-2 py-1 w-full my-1 bg-white font-mono" />
                      <span className={p.tax.typed && !isValidVatNumber(p.tax.typed) ? 'text-red-600' : ''}>{p.tax.typed && !isValidVatNumber(p.tax.typed) ? t.vatBad : t.vatHint}</span>
                    </>} />
                  <Choice on={p.tax.decision?.kind === 'oos'} onPick={() => p.onTax({ ...p.tax, decision: { kind: 'oos' } })} title={t.oos} hint={t.oosHint} id="oos" />
                </div>
                {plan.zohoNote && (
                  <div className="bg-amber-50 border border-amber-200 rounded-lg p-3 text-sm flex justify-between items-start gap-2" data-testid="zoho-note">
                    <div>📝 {t.note}<br /><i>"{plan.zohoNote}"</i></div>
                    <button className="border border-amber-300 bg-white rounded px-2 py-1 text-xs flex items-center gap-1"
                      onClick={() => { void navigator.clipboard?.writeText(plan.zohoNote!).then(() => p.addLog(t.copied, 'success'), () => undefined); }}>
                      <Copy size={12} /> {t.copy}
                    </button>
                  </div>
                )}
              </>
            )}
          </div>

          {oosRows.length > 0 && (plan.blocked === 'oos-choice' || plan.explicitOos) && (
            <div className={`rounded-xl p-4 ${p.tax.explicitOos ? 'bg-white border border-slate-200' : 'border-2 border-dashed border-amber-400 bg-amber-50/40'}`} data-testid="explicit-oos">
              <h3 className="font-semibold mb-1">{p.tax.explicitOos ? t.oosTitle(oosRows.length).replace('⏳ ', '') : t.oosTitle(oosRows.length)}</h3>
              <div className="text-xs text-slate-500 mb-2">{t.oosExplain}</div>
              <table className="w-full text-sm mb-3">
                <thead><tr className="text-slate-500 bg-slate-50"><th className="text-start p-2">{t.row}</th><th className="text-start p-2">{t.name}</th><th className="text-start p-2">{t.taxCol}</th></tr></thead>
                <tbody>
                  {oosRows.slice(0, 5).map((r) => (
                    <tr key={r} className="border-t border-slate-100"><td className="p-2">{excelRow(r)}</td><td className="p-2">{cellText(p.rows[r]?.[col('name') ?? -1])}</td><td className="p-2">{taxCols.map((c) => cellText(p.rows[r]?.[c])).filter(Boolean).join(' · ')}</td></tr>
                  ))}
                </tbody>
              </table>
              {oosRows.length > 5 && <div className="text-xs text-slate-500 mb-2">{t.more(oosRows.length - 5)}</div>}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <Choice on={p.tax.explicitOos === 'oos'} onPick={() => p.onTax({ ...p.tax, explicitOos: 'oos' })} title={t.oosKeep} hint={t.oosKeepHint} id="oos-keep" />
                <Choice on={p.tax.explicitOos === 's'} onPick={() => p.onTax({ ...p.tax, explicitOos: 's' })} title={t.oosS} hint={t.oosSHint} id="oos-s" />
              </div>
            </div>
          )}

          <div className="flex justify-between items-center flex-wrap gap-2">
            <button onClick={() => setTab('a')} className="border border-slate-200 bg-white px-4 py-2 rounded-lg flex items-center gap-2"><BackArrow size={16} /> {t.back}</button>
            <div className="flex items-center gap-3">
              <span className={`text-sm font-semibold ${plan.ready ? 'text-emerald-700' : 'text-red-700'}`} data-testid="tax-status">
                {t.status[plan.ready ? 'ready' : plan.blocked!]}
              </span>
              <button onClick={p.onNext} disabled={!p.onNext || ready.pending > 0} title={ready.pending > 0 ? t.lockTitle(ready.pending) : undefined} data-testid="to-phase-4"
                className="bg-indigo-600 disabled:bg-slate-300 text-white font-semibold px-5 py-2 rounded-lg flex items-center gap-2">
                <Layers size={16} /> {t.nextPhase} <Arrow size={16} />
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

// --- Pieces ----------------------------------------------------------------------

type Texts = typeof T['ar'];

const GroupRow: React.FC<{
  g: IssueGroup; run: CheckRun; t: Texts; lang: 'ar' | 'en'; decisions: Decisions;
  show: (v: unknown) => string; onDecide: (d: Decision) => void; onOpen: () => void; onMapping?: () => void;
}> = ({ g, run, t, lang, decisions, show, onDecide, onOpen, onMapping }) => {
  const explicit = NEEDS_DECISION.has(g.rule);
  const d = decisions.rules[g.rule] ?? (explicit ? undefined : 'accept');
  const info = GENERATED_INFO.has(g.rule);
  const waiting = g.rows.filter((r) => isPending(decisions, g.rule, r)).length; // one decision per row
  const rejectedBlocks = d === 'reject' && BLOCKS_WHEN_REJECTED.has(g.rule);
  const samples = g.findings.slice(0, SAMPLE_COUNT);
  const to = lang === 'ar' ? '←' : '→';
  // One frame per state, same padding in all of them (no jump when the decision changes).
  const frame = waiting > 0 ? 'border-2 border-dashed border-amber-400 bg-amber-50/40'
    : rejectedBlocks ? 'border border-red-200 bg-red-50/60'
    : info ? 'border border-blue-100 bg-blue-50/30'
    : 'border border-transparent border-b-slate-100';
  return (
    <div tabIndex={-1} className={`flex items-center justify-between gap-3 p-3 mb-2 rounded-lg flex-wrap ${frame}`} data-testid={`issue-group-${g.rule}`}>
      <div className="flex items-start gap-3 min-w-0">
        <div className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 ${info ? 'bg-blue-50' : rejectedBlocks ? 'bg-red-50' : ICON_BG[g.severity]}`}>{info ? INFO_ICON : rejectedBlocks ? ICON.block : ICON[g.severity]}</div>
        <div className="min-w-0">
          <div className="font-semibold flex items-center gap-2 flex-wrap">{RULES[g.rule][lang]} — {t.nRows(g.rows.length)}
            {explicit && g.rule !== 'boolean-x' && waiting === 0 && d === 'accept' && <span className="text-xs font-semibold rounded-full px-2 py-0.5 bg-emerald-50 text-emerald-700">{t.acceptedPill}</span>}
            {rejectedBlocks && <span className="text-xs font-semibold rounded-full px-2 py-0.5 bg-red-50 text-red-700" data-testid={`rejected-pill-${g.rule}`}>{t.rejectedPill}</span>}
          </div>
          <div className="text-xs text-slate-500 truncate">
            {samples.map((f, i) => (
              <span key={i}>
                {i > 0 && <span className="mx-2 text-slate-300">·</span>}
                {g.rule === 'id-repaired-trimmed' ? (
                  <><Trimmed from={show(before(run, f))} kept={show(after(run, f))} /> {to} <span className="text-emerald-700 font-semibold">{show(after(run, f))}</span></>
                ) : g.changes ? (
                  <><span className="line-through text-red-500">{show(before(run, f))}</span> {to} <span className="text-emerald-700 font-semibold">{show(after(run, f))}</span></>
                ) : (
                  <span className="font-mono">{show(before(run, f))}</span>
                )}
              </span>
            ))}
            {g.findings.length > SAMPLE_COUNT && '…'}
          </div>
          {g.rule === 'id-repaired-trimmed' && <div className="text-xs text-slate-500 mt-1">{t.trimmedHint}</div>}
          {g.rule === 'barcode-text' && onMapping && <button onClick={onMapping} className="text-xs text-indigo-700 underline mt-1 inline-flex items-center gap-1" data-testid="to-mapping">{lang === 'ar' ? <ArrowRight size={12} /> : <ArrowLeft size={12} />} {t.toMapping}</button>}
          {rejectedBlocks && <div className="text-xs text-red-700 mt-1" data-testid={`reject-blocks-${g.rule}`}>⛔ {DUP_RULES.has(g.rule) ? t.rejectBlocksDup : t.rejectBlocks}</div>}
        </div>
      </div>
      {g.severity === 'block' ? (
        <button onClick={onOpen} className="bg-indigo-600 text-white text-sm font-semibold rounded-lg px-4 py-1.5" data-testid={`fix-here-${g.rule}`}>{t.fixHere}</button>
      ) : info ? (
        <div className="flex border border-slate-200 rounded-lg overflow-hidden text-xs font-semibold bg-white">
          <Seg on={false} onClick={onOpen} id={`view-${g.rule}`}>{t.view}</Seg>
        </div>
      ) : (
        <div className="flex border border-slate-200 rounded-lg overflow-hidden text-xs font-semibold">
          {g.changes || explicit ? (
            <>
              {waiting > 0 && <span className="px-3 py-1.5 text-amber-700 bg-white" data-testid={`pending-${g.rule}`}>{t.decide}{waiting < g.findings.length ? ` (${waiting})` : ''}</span>}
              <Seg on={d === 'accept'} onClick={() => onDecide('accept')} id={`decide-${g.rule}-accept`}>{g.severity === 'auto' ? t.applied : t.accept}</Seg>
              <Seg on={d === 'reject'} onClick={() => onDecide('reject')} id={`decide-${g.rule}-reject`}>{g.severity === 'auto' ? t.undo : t.reject}</Seg>
            </>
          ) : (
            <Seg on onClick={() => undefined} id={`decide-${g.rule}-accept`}>{t.ignore}</Seg>
          )}
          <Seg on={false} onClick={onOpen} id={`view-${g.rule}`}>{t.view}</Seg>
        </div>
      )}
    </div>
  );
};

/** A repaired code with the part that was cut off highlighted (`6281011411021[/2]`). */
const Trimmed: React.FC<{ from: string; kept: string }> = ({ from, kept }) => {
  const i = from.indexOf(kept);
  if (i < 0) return <span className="font-mono" dir="ltr">{from}</span>;
  const cut = (x: string) => x && <mark className="bg-amber-200 rounded px-0.5">{x}</mark>;
  return <span className="font-mono" dir="ltr" data-testid="trimmed">{cut(from.slice(0, i))}{kept}{cut(from.slice(i + kept.length))}</span>;
};

const Seg: React.FC<{ on: boolean; onClick: () => void; id: string; children: React.ReactNode }> = ({ on, onClick, id, children }) => (
  <button onClick={onClick} data-testid={id} aria-pressed={on}
    className={`px-3 py-1.5 ${on ? 'bg-indigo-600 text-white' : 'bg-white text-slate-600 hover:bg-slate-50'}`}>{children}</button>
);

const ReadinessBar: React.FC<{ block: number; pending: number; confirm: number; total: number }> = ({ block, pending, confirm, total }) => {
  const pct = (n: number) => (n > 0 ? Math.max(4, (n / total) * 100) : 0);
  const b = pct(block), w = pct(pending), c = pct(confirm);
  const scale = b + w + c > 100 ? 100 / (b + w + c) : 1;
  return (
    <div className="flex h-2 rounded overflow-hidden bg-emerald-600" data-testid="readiness-bar">
      <div className="bg-red-500" style={{ width: `${b * scale}%` }} />
      <div style={{ width: `${w * scale}%`, background: 'repeating-linear-gradient(45deg,#f59e0b 0 6px,#fde68a 6px 12px)' }} />
      <div className="bg-amber-300" style={{ width: `${c * scale}%` }} />
    </div>
  );
};

const Kpi: React.FC<{ n: React.ReactNode; l: string; tone?: string }> = ({ n, l, tone = 'text-slate-900' }) => (
  <div className="bg-white rounded-xl border border-slate-200 p-3">
    <div className={`text-2xl font-bold ${tone}`}>{n}</div>
    <div className="text-xs text-slate-500">{l}</div>
  </div>
);

const Pill: React.FC<{ ok: boolean; children: React.ReactNode }> = ({ ok, children }) => (
  <span className={`text-xs font-semibold px-2 py-0.5 rounded-full ${ok ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-600'}`}>{children}</span>
);

const Choice: React.FC<{ on: boolean; onPick: () => void; title: string; hint: React.ReactNode; id: string }> = ({ on, onPick, title, hint, id }) => (
  <div role="radio" aria-checked={on} tabIndex={0} onClick={onPick} onKeyDown={(e) => { if (e.key === ' ' || e.key === 'Enter') onPick(); }} data-testid={`tax-choice-${id}`}
    className={`border rounded-xl p-3 cursor-pointer ${on ? 'border-indigo-500 bg-indigo-50 ring-2 ring-indigo-100' : 'border-slate-200 hover:bg-slate-50'}`}>
    <div className="font-semibold flex items-center gap-2"><span className={`w-3.5 h-3.5 rounded-full border-2 ${on ? 'border-indigo-600 bg-indigo-600' : 'border-slate-400'}`} /> {title}</div>
    <div className="text-xs text-slate-600 mt-1">{hint}</div>
  </div>
);

export default ReviewStep;
