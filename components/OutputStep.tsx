/**
 * Auto Import — phase 4: the Rewaa files.
 *
 *   A. Output files — one file per product kind, Quick or Full for simple
 *      products (Quick by default, Full when a column needs it), template
 *      language (Arabic by default), branches, file names, downloads.
 *   B. Preview — a file as it will be written, each cell coloured by what
 *      the tool did to it.
 *   C. Pre-upload check — the files checked together, and what changed.
 *
 * The files are built by utils/core/output.ts (tested there).
 */
import React, { useEffect, useMemo, useState } from 'react';
import { Download, ArrowLeft, ArrowRight, Upload, Package, Puzzle, Sandwich, ListPlus, RefreshCw } from 'lucide-react';
import * as XLSX from 'xlsx';
import JSZip from 'jszip';
import type { LogEntry } from '../types';
import type { ProductGroup } from '../utils/core/classify';
import {
  runChecks, finalRows, bySheetRow, cellMarks, countNameless, groupFindings, readiness, decisionFor, isPending, issueReport, cellText, before, after,
  type CheckRun,
} from '../utils/core/review';
import { isNamelessName } from '../utils/core/validate';
import { planTax, taxMarks, type VatSources } from '../utils/core/tax';
import { buildOutputs, checkOutputs, safeFileBase, type OutputFile, type FullReason, type OutputCheck, type FileKind } from '../utils/core/output';
import type { BranchCols } from '../utils/core/branches';
import { downloadBytes, XLSX_MIME, ZIP_MIME } from '../services/download';
import { workbookBytes } from '../services/outputWorkbook';
import type { ReviewState, TaxState } from './ReviewStep';
import { arPlural, arRows, arProducts, enCount } from '../utils/core/plural';

interface Props {
  fileName: string;
  headers: string[];
  rows: unknown[][];
  sourceRows: number[];
  /** Template filler rows left out (file row numbers), for the summary and the Zoho note. */
  skippedRows?: number[];
  fields: Record<string, number[]>;
  groups: readonly ProductGroup[];
  /** Phase 3's result; when missing (phase 3 not opened yet) the checks run here. */
  run: CheckRun | null;
  variableRows: ReadonlySet<number>;
  review: ReviewState;
  tax: TaxState;
  vatSources?: VatSources;
  /** Branch names from the platform settings page (extension, phase 5). */
  branches?: readonly string[];
  /** Products of the file's other sheets (SKU, name), for the composite ingredient check. */
  siblings?: readonly { sku: unknown; name: unknown }[];
  /** The siblings' SKUs (the same list), for the checks when phase 3 was skipped. */
  knownSkus?: readonly unknown[];
  /** A multi-branch merchant (phase 1): each branch's quantity / price column. */
  branchCols?: BranchCols;
  /** False: each branch has its own prices. Default true. */
  samePrices?: boolean;
  lang: 'ar' | 'en';
  addLog: (msg: string, type?: LogEntry['type']) => void;
  onBack: () => void;
  onFixTax: () => void;
  /** The files as built now, for phase 5. */
  onBuilt?: (b: BuiltOutputs) => void;
  /** Go to phase 5. */
  onNext?: () => void;
  sheetPicker?: React.ReactNode;
}

export interface BuiltOutputs {
  /** The files to upload — simple products always in Full (the import API rejects Quick). */
  files: OutputFile[];
  /** A red item in the pre-upload check. */
  blocked: boolean;
  taxReady: boolean;
  /** The merchant's VAT number when registered (from the tax decision). */
  vat?: string;
  /** Empty template rows left out of the sheet. */
  skipped?: number;
  /** Products named "منتج بدون اسم – SKU" (listed in the Zoho note). */
  nameless?: number;
  /** Their row in the client's Excel, by that name (for the attached list). */
  namelessRows?: Record<string, number>;
  /** Registered merchant: products the client marked "out of scope", and what they got (Zoho note). */
  explicitOos?: { count: number; as: 'oos' | 's' };
}

const T = {
  ar: {
    tabA: 'أ. الملفات الناتجة', tabB: 'ب. معاينة ملف', tabC: 'ج. فحص قبل الرفع',
    rowsIn: 'صف من ملف العميل', filesOut: 'ملفات بتطلع', kinds: 'بسيط · متعدد (متغيرات) · مركّب', attention: 'ملف يحتاج انتباهك',
    plan: 'خطة الملفات', tplLang: 'لغة القالب:', ready: 'جاهز', needs: 'يحتاج انتباه', manual: 'يدوي', afterLink: 'بعد الربط بالحساب',
    simpleTitle: (n: number) => `المنتجات البسيطة — ${arProducts(n)}`, quick: 'Quick Import (15 عمود)', full: 'Full Import (45 عمود)',
    adviceQuick: 'اقترحت Quick: ما فيه حزم ولا أسعار جملة/أونلاين ولا خيارات بيع وشراء. لو فيه أي منها يتحول Full تلقائياً.',
    adviceFull: (r: string) => `اقترحت Full لأن الملف فيه: ${r}.`,
    reasons: { packs: 'حزم', wholesale: 'سعر جملة', online: 'سعر أونلاين', 'sell-buy': 'خيارات بيع/شراء', brand: 'علامة تجارية', description: 'وصف', tracking: 'وزن/دفعات/رقم تسلسلي' } as Record<FullReason, string>,
    quickLoses: (r: string) => `⚠ Quick ما فيه أعمدة لـ: ${r} — بتضيع.`,
    dropsSub: '⚠ قالب Full فيه عمود تصنيف واحد — التصنيفات الفرعية ما تنكتب. Quick يكتبها.',
    variableTitle: (p: number, v: number) => `المنتجات المتعددة — ${arProducts(p)} ← ${arPlural(v, { zero: 'ولا متغير', one: 'متغير واحد', two: 'متغيرين', few: '{n} متغيرات', many: '{n} متغير' })}`,
    variableWhy: 'ما فيه Quick Import للمتعدد. اسم المتغير ينكتب تلقائياً — بدون شرطة.', variableTpl: 'Full Import — متعدد',
    compositeTitle: (n: number) => `المنتجات المركّبة — ${arProducts(n)}`, compositeTpl: 'قالب المركّب — حتى 30 مكوّن',
    missingIng: (n: number, ex: string) => `⚠ ${n} مكوّن مو موجود في الملف (${ex}) — لازم يكون في الحساب. يتأكد منه في المرحلة 5، أو تضيفه كمنتج بسيط.`,
    allIngredients: 'كل المكوّنات موجودة في الملف.',
    modifiersTitle: 'الإضافات (Modifiers)', modifiersWhy: 'ما لها ملف رفع — تنضاف حسب اللي أرسله العميل.',
    bulkTitle: 'تحديث منتجات موجودة (Bulk Update)', bulkWhy: 'رواء يرفض SKU موجود في الحساب. بعد الربط (المرحلة 5) الأداة تسألك: تحدّث المنتجات الموجودة أو تتخطاها.',
    preview: 'معاينة', download: 'تنزيل', downloadAll: 'تنزيل الكل (ZIP)', downloadThis: 'تنزيل هذا الملف',
    branches: 'الفروع — من صفحة إعدادات المنصة', branchRead: '✓ انقرأت من حساب التاجر', branchDefault: 'الفرع الرئيسي فقط',
    branchHint: 'أعمدة الكمية لكل فرع تنكتب بأسماء الفروع زي ما هي في المنصة.',
    branchNote: 'في الموقع (بدون ربط بالحساب) يُكتب الفرع الرئيسي DEF بس. أسماء الفروع تنقرأ من صفحة الإعدادات في الإضافة بعد الربط (المرحلة 5).',
    branchCol: 'الفرع في المنصة', branchCols: 'الأعمدة في الملف', mainBranch: 'الفرع الرئيسي',
    names: 'اسم الملفات', namesHint: 'الاسم من التاسك لما تكون في الإضافة، أو من اسم ملف العميل.',
    backPhase: 'رجوع للفحص', nextC: 'التالي: فحص قبل الرفع', back: 'رجوع للملفات',
    legendFix: 'أصلحناه', legendGen: 'ولّدناه / من قرار (SKU، الضريبة، اسم المتغير)', legendNone: 'بدون لون = من ملف العميل كما هو',
    changedOnly: 'اعرض الصفوف المعدّلة بس', previewNote: (shown: number, total: number) => `معاينة ${shown} من ${arRows(total)} · الأعمدة الفاضية كلها مخفية هنا وتطلع في الملف.`,
    noFiles: 'ما فيه منتجات تطلع — كل الصفوف محذوفة؟',
    together: 'فحص الملفات مع بعض', changes: 'وش تغيّر عن ملف العميل',
    checks: {
      required: ['الحقول المطلوبة معبّاة', 'الاسم و SKU في كل الملفات'],
      'sku-unique': ['ما فيه SKU مكرر بين الملفات', 'البسيط + المتغيرات + الحزم'],
      'barcode-unique': ['ما فيه باركود مكرر بين الملفات', ''],
      'variable-names': ['أسماء المتعدد بدون شرطة ولا سطر جديد', ''],
      ingredients: ['مكوّنات المركّب', 'مكوّنات مو في الملف — يتأكد منها في الحساب قبل الرفع'],
      existing: ['منتجات موجودة في الحساب', 'ما نعرف إلا بعد الربط — الأداة تسألك في الرفع: تحديث أو تخطي، مع تقرير للعميل'],
      tax: ['قرار الضريبة', ''],
      phase3: ['مشاكل أو قرارات باقية من الفحص', 'لازم تنصلح أو تقررها في المرحلة 3 قبل الرفع'],
    } as Record<OutputCheck['id'], [string, string]>,
    taxOk: 'متخذ ✓', taxWaiting: 'بانتظار القرار — تقدر تنزّل الملفات، بس الرفع موقوف', changeDecision: 'غيّر القرار', phase5: 'المرحلة 5', view: 'عرض',
    skippedL: 'صفوف قالب فاضية تجاهلناها', notCounted: 'ما تنحسب', rowsInL: 'صفوف دخلت', deletedL: 'صفوف حذفتها أنت', rowsOutL: 'صفوف طلعت', autoL: 'إصلاحات تلقائية', acceptedL: 'إصلاحات وافقت عليها',
    rejectedL: 'إصلاحات رفضتها', generatedL: 'SKU مولّد', report: 'تقرير التغييرات (Excel)',
    blocked: 'الرفع موقوف:', blockedWhy: 'فيه بنود حمراء فوق. الملفات جاهزة للتنزيل.', allGood: 'كل شي جاهز للرفع ✓',
    nextPhase: 'التالي: الرفع — المرحلة 5', downloaded: (n: string) => `نزل: ${n}`,
    fileKind: { simple: 'بسيط', variable: 'متعدد', composite: 'مركّب' } as Record<FileKind, string>,
    rows: 'صف',
  },
  en: {
    tabA: 'A. Output files', tabB: 'B. Preview', tabC: 'C. Pre-upload check',
    rowsIn: 'rows in the client file', filesOut: 'files to write', kinds: 'simple · variable (variants) · composite', attention: 'file(s) need attention',
    plan: 'File plan', tplLang: 'Template language:', ready: 'Ready', needs: 'Needs attention', manual: 'Manual', afterLink: 'after connecting',
    simpleTitle: (n: number) => `Simple products — ${n}`, quick: 'Quick Import (15 columns)', full: 'Full Import (45 columns)',
    adviceQuick: 'Suggested Quick: no packs, no wholesale/online price, no sell/buy options. Any of those switches to Full automatically.',
    adviceFull: (r: string) => `Suggested Full because the file has: ${r}.`,
    reasons: { packs: 'packs', wholesale: 'wholesale price', online: 'online price', 'sell-buy': 'sell/buy options', brand: 'brand', description: 'description', tracking: 'weighed/batch/serial' } as Record<FullReason, string>,
    quickLoses: (r: string) => `⚠ Quick has no columns for: ${r} — they will be lost.`,
    dropsSub: '⚠ The Full template has one category column — subcategories are not written. Quick writes them.',
    variableTitle: (p: number, v: number) => `Variable products — ${p} → ${enCount(v, 'variant')}`,
    variableWhy: 'There is no Quick Import for variable products. Variant names are written automatically — no hyphens.', variableTpl: 'Full Import — variable',
    compositeTitle: (n: number) => `Composite products — ${n}`, compositeTpl: 'Composite template — up to 30 ingredients',
    missingIng: (n: number, ex: string) => `⚠ ${n} ingredient(s) not in the file (${ex}) — they must exist in the account. Checked in phase 5, or add them as simple products.`,
    allIngredients: 'Every ingredient is in the file.',
    modifiersTitle: 'Modifiers', modifiersWhy: 'No upload file — added according to what the client sent.',
    bulkTitle: 'Update existing products (Bulk Update)', bulkWhy: 'Rewaa rejects a SKU already in the account. After connecting (phase 5) the tool asks whether to update or skip them.',
    preview: 'Preview', download: 'Download', downloadAll: 'Download all (ZIP)', downloadThis: 'Download this file',
    branches: 'Branches — from the platform settings page', branchRead: '✓ read from the merchant account', branchDefault: 'Main branch only',
    branchHint: 'Each branch gets its own quantity column, named as on the platform.',
    branchNote: 'On the website (not connected) only the main branch DEF is written. Branch names are read from the settings page by the extension after connecting (phase 5).',
    branchCol: 'Branch on the platform', branchCols: 'Columns in the file', mainBranch: 'Main branch',
    names: 'File names', namesHint: 'From the task in the extension, or from the client file name.',
    backPhase: 'Back to checks', nextC: 'Next: pre-upload check', back: 'Back to files',
    legendFix: 'fixed', legendGen: 'generated / from a decision (SKU, tax, variant name)', legendNone: 'no colour = as in the client file',
    changedOnly: 'Changed rows only', previewNote: (shown: number, total: number) => `Showing ${shown} of ${enCount(total, 'row')} · fully empty columns are hidden here and kept in the file.`,
    noFiles: 'No products to write — every row deleted?',
    together: 'The files checked together', changes: 'What changed from the client file',
    checks: {
      required: ['Required fields filled', 'Name and SKU in every file'],
      'sku-unique': ['No SKU repeated across files', 'simple + variants + packs'],
      'barcode-unique': ['No barcode repeated across files', ''],
      'variable-names': ['Variable names without hyphens or line breaks', ''],
      ingredients: ['Composite ingredients', 'Not in the file — checked in the account before upload'],
      existing: ['Products already in the account', 'Known only after connecting — the upload step asks: update or skip, with a report for the client'],
      tax: ['Tax decision', ''],
      phase3: ['Issues or decisions left from the checks', 'Must be fixed or decided in phase 3 before upload'],
    } as Record<OutputCheck['id'], [string, string]>,
    taxOk: 'made ✓', taxWaiting: 'Pending — you can download the files, but upload is blocked', changeDecision: 'Change decision', phase5: 'Phase 5', view: 'View',
    skippedL: 'Empty template rows left out', notCounted: 'not counted', rowsInL: 'Rows in', deletedL: 'Rows you deleted', rowsOutL: 'Rows out', autoL: 'Automatic fixes', acceptedL: 'Fixes you accepted',
    rejectedL: 'Fixes you rejected', generatedL: 'Generated SKUs', report: 'Changes report (Excel)',
    blocked: 'Upload blocked:', blockedWhy: 'see the red items above. The files are ready to download.', allGood: 'Everything is ready to upload ✓',
    nextPhase: 'Next: upload — phase 5', downloaded: (n: string) => `Downloaded: ${n}`,
    fileKind: { simple: 'Simple', variable: 'Variable', composite: 'Composite' } as Record<FileKind, string>,
    rows: 'rows',
  },
};

const PREVIEW_LIMIT = 100;
const MARK_BG = { fix: 'bg-emerald-100', gen: 'bg-blue-100' } as const;


const OutputStep: React.FC<Props> = (p) => {
  const t = T[p.lang];
  const [tab, setTab] = useState<'a' | 'b' | 'c'>('a');
  const [simpleTemplate, setSimpleTemplate] = useState<'auto' | 'quick' | 'full'>('auto');
  const [tplLang, setTplLang] = useState<'ar' | 'en'>('ar');
  const [baseName, setBaseName] = useState(() => safeFileBase(p.fileName));
  const [previewKind, setPreviewKind] = useState<FileKind | null>(null);
  const [changedOnly, setChangedOnly] = useState(false);
  const branches = useMemo(() => (p.branches?.length ? p.branches : ['DEF']), [p.branches]);
  const [pickedBranches, setPickedBranches] = useState<string[]>(() => [...branches]);
  // New branch names from the account (phase 5): all of them, by default.
  useEffect(() => { setPickedBranches([...branches]); }, [branches]);
  const { edits, decisions } = p.review;
  const [ownRun, setOwnRun] = useState<CheckRun | null>(null);
  useEffect(() => {
    if (p.run) return;
    let alive = true;
    runChecks({ rows: p.rows, headers: p.headers, fields: p.fields, variableRows: p.variableRows, knownSkus: p.knownSkus }, edits)
      .then((r) => { if (alive) setOwnRun(r); })
      .catch((e: Error) => p.addLog(`Checks: ${e.message}`, 'error'));
    return () => { alive = false; };
    // addLog is a fresh function every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.run, p.rows, p.headers, p.fields, p.variableRows, p.knownSkus, edits]);
  const run = p.run ?? ownRun;

  // Branches set in phase 1 are all written (their columns are chosen in phase 2); else the picker below.
  const outBranches = useMemo(() => (p.branchCols ? [...branches] : branches.filter((b, i) => i === 0 || pickedBranches.includes(b))), [p.branchCols, branches, pickedBranches]);
  const built = useMemo(() => {
    if (!run) return null;
    const fin = finalRows(run, p.headers.length, decisions, edits);
    const sheet = { headers: p.headers, fields: p.fields, rows: bySheetRow(fin, p.rows.length) };
    const { headers, fields, rows } = sheet;
    const marks = cellMarks(run, decisions, edits);
    const taxCols = [...(p.fields.tax ?? []), ...(p.fields.taxable ?? [])];
    const taxDecision = p.tax.decision?.kind === 'vat' ? { kind: 'vat' as const, number: p.tax.typed } : p.tax.decision;
    const plan = planTax({ sources: p.vatSources ?? {}, decision: taxDecision, marks: taxMarks(p.rows, taxCols, edits), explicitOos: p.tax.explicitOos, lang: p.lang });
    const out = buildOutputs({
      headers, fields, rows, groups: p.groups, taxCodes: plan.codes, marks,
      simpleTemplate, lang: tplLang, branches: outBranches, baseName, siblings: p.siblings, branchCols: p.branchCols, samePrices: p.samePrices,
    });
    // The platform's import API takes the Full template only (a Quick file is rejected as
    // "does not match the Rewaa import template" — tested on a live account), so the files
    // to upload always use Full for simple products; the downloads keep the chosen template.
    const upload = out.files.some((f) => f.template.startsWith('quick'))
      ? buildOutputs({
        headers, fields, rows, groups: p.groups, taxCodes: plan.codes, marks,
        simpleTemplate: 'full', lang: tplLang, branches: outBranches, baseName, siblings: p.siblings, branchCols: p.branchCols, samePrices: p.samePrices,
      }).files
      : out.files;
    const groups = groupFindings(run);
    const rd = readiness(groups, p.rows.length, edits, decisions);
    const blocking = rd.block + rd.pending;
    const checks = checkOutputs(out.files, { taxReady: plan.ready, phase3Blocking: blocking });
    // What changed.
    let auto = 0; let accepted = 0; let rejected = 0; let generated = 0;
    for (const g of groups) {
      if (!g.changes || g.severity === 'block') continue;
      for (const f of g.findings) {
        if (cellText(before(run, f)) === cellText(after(run, f))) continue;
        // An undecided fix is not "accepted" (phase 4 is normally locked until none is left).
        if (isPending(decisions, f.rule, f.rowIndex)) continue;
        const ok = decisionFor(decisions, f.rule, f.rowIndex) === 'accept';
        if (!ok) rejected++;
        else if (g.severity === 'auto') auto++;
        else accepted++;
        if (ok && (f.rule === 'sku-missing' || f.rule === 'pack-sku-missing')) generated++;
      }
    }
    const namelessRows: Record<string, number> = {};
    const nameCol = p.fields.name?.[0];
    if (nameCol !== undefined) sheet.rows.forEach((row, r) => { if (row && isNamelessName(row[nameCol])) namelessRows[String(row[nameCol])] = (p.sourceRows[r] ?? r) + 1; });
    return { ...out, upload, plan, checks, groups, nameless: countNameless(sheet), namelessRows, stats: { auto, accepted, rejected, generated } };
  }, [run, p.headers, p.rows, p.fields, p.groups, p.tax, p.vatSources, p.lang, decisions, edits, simpleTemplate, tplLang, outBranches, baseName, p.siblings, p.branchCols, p.samePrices]);

  // Phase 5 uploads exactly what is shown here.
  useEffect(() => {
    if (built && p.onBuilt) p.onBuilt({ files: built.upload, blocked: built.checks.some((c) => c.status === 'block'), taxReady: built.plan.ready, vat: built.plan.vat, skipped: p.skippedRows?.length ?? 0, nameless: built.nameless, namelessRows: built.namelessRows, explicitOos: built.plan.explicitOos });
    // onBuilt is a fresh function every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [built]);

  const Arrow = p.lang === 'ar' ? ArrowLeft : ArrowRight;
  const BackArrow = p.lang === 'ar' ? ArrowRight : ArrowLeft;

  if (!built) return <div className="bg-white rounded-xl border border-slate-200 p-6 text-center text-slate-500">…</div>;
  const { files, advice, checks, plan, stats } = built;
  const simple = files.find((f) => f.kind === 'simple');
  const variable = files.find((f) => f.kind === 'variable');
  const composite = files.find((f) => f.kind === 'composite');
  const attention = files.filter((f) => f.missingIngredients.length || f.droppedSubcategories).length;
  const blocked = checks.some((c) => c.status === 'block');
  const lostInQuick = simple && simple.template.startsWith('quick') ? advice.reasons : [];

  const download = (f: OutputFile) => {
    downloadBytes(workbookBytes(f), f.fileName, XLSX_MIME);
    p.addLog(t.downloaded(f.fileName), 'success');
  };
  const downloadAll = async () => {
    const zip = new JSZip();
    for (const f of files) zip.file(f.fileName, workbookBytes(f));
    const blob = await zip.generateAsync({ type: 'blob' });
    const name = `${baseName}.zip`;
    downloadBytes(blob, name, ZIP_MIME);
    p.addLog(t.downloaded(name), 'success');
  };
  const downloadReport = () => {
    if (!run) return;
    const ws = XLSX.utils.aoa_to_sheet(issueReport(run, built.groups, p.headers, decisions, p.lang, (r) => (p.sourceRows[r] ?? r) + 1));
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, p.lang === 'ar' ? 'التغييرات' : 'Changes');
    downloadBytes(new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer), `${baseName}_${p.lang === 'ar' ? 'التغييرات' : 'changes'}.xlsx`, XLSX_MIME);
  };
  const openPreview = (k: FileKind) => { setPreviewKind(k); setTab('b'); };

  return (
    <div className="space-y-4" data-testid="output-step">
      <div className="flex gap-2 flex-wrap items-center justify-between">
        <div className="flex gap-2 flex-wrap">
          {(['a', 'b', 'c'] as const).map((k) => (
            <button key={k} onClick={() => setTab(k)} data-testid={`output-tab-${k}`}
              className={`px-4 py-2 rounded-lg text-sm font-semibold border ${tab === k ? 'bg-indigo-600 text-white border-indigo-600' : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'}`}>
              {k === 'a' ? t.tabA : k === 'b' ? t.tabB : t.tabC}
            </button>
          ))}
        </div>
        {p.sheetPicker}
      </div>

      {/* ===== A: files ===== */}
      {tab === 'a' && (
        <div className="space-y-4">
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            <Kpi n={p.rows.length} l={t.rowsIn} />
            <Kpi n={files.length} l={t.filesOut} />
            <Kpi n={`${simple?.products ?? 0} · ${variable?.products ?? 0} (${variable?.rows.length ?? 0}) · ${composite?.products ?? 0}`} l={t.kinds} tone="text-emerald-700" />
            <Kpi n={attention} l={t.attention} tone={attention ? 'text-amber-700' : 'text-slate-900'} />
          </div>

          <div className="bg-white rounded-xl border border-slate-200 p-4 space-y-3">
            <div className="flex justify-between items-center flex-wrap gap-2">
              <h3 className="font-semibold">{t.plan}</h3>
              <div className="flex items-center gap-2 text-sm">
                <span className="text-slate-500">{t.tplLang}</span>
                <Seg on={tplLang === 'ar'} onClick={() => setTplLang('ar')} id="tpl-lang-ar">عربي</Seg>
                <Seg on={tplLang === 'en'} onClick={() => setTplLang('en')} id="tpl-lang-en">English</Seg>
              </div>
            </div>
            {files.length === 0 && <div className="text-slate-500">{t.noFiles}</div>}

            {simple && (
              <FileCard icon={<Package size={20} />} tone="bg-emerald-50 text-emerald-700" title={t.simpleTitle(simple.products)}
                status={simple.droppedSubcategories || lostInQuick.length ? 'warn' : 'ok'} t={t} id="simple"
                onPreview={() => openPreview('simple')} onDownload={() => download(simple)}>
                <div className="flex gap-2 flex-wrap mt-2">
                  <Radio on={simple.template.startsWith('quick')} onClick={() => setSimpleTemplate('quick')} id="tpl-quick">{t.quick}</Radio>
                  <Radio on={simple.template === 'full-simple'} onClick={() => setSimpleTemplate('full')} id="tpl-full">{t.full}</Radio>
                </div>
                <div className="text-xs text-slate-500 mt-1" data-testid="simple-advice">
                  💡 {advice.template === 'quick' ? t.adviceQuick : t.adviceFull(advice.reasons.map((r) => t.reasons[r]).join('، '))}
                </div>
                {lostInQuick.length > 0 && <div className="text-xs text-amber-700 mt-1">{t.quickLoses(lostInQuick.map((r) => t.reasons[r]).join('، '))}</div>}
                {simple.droppedSubcategories && <div className="text-xs text-amber-700 mt-1">{t.dropsSub}</div>}
              </FileCard>
            )}

            {variable && (
              <FileCard icon={<Puzzle size={20} />} tone="bg-indigo-50 text-indigo-700" title={t.variableTitle(variable.products, variable.rows.length)}
                status="ok" t={t} id="variable" onPreview={() => openPreview('variable')} onDownload={() => download(variable)}>
                <div className="flex gap-2 flex-wrap mt-2"><Chip>{t.variableTpl}</Chip></div>
                <div className="text-xs text-slate-500 mt-1">{t.variableWhy}</div>
              </FileCard>
            )}

            {composite && (
              <FileCard icon={<Sandwich size={20} />} tone="bg-amber-50 text-amber-700" title={t.compositeTitle(composite.products)}
                status={composite.missingIngredients.length ? 'warn' : 'ok'} t={t} id="composite" onPreview={() => openPreview('composite')} onDownload={() => download(composite)}>
                <div className="flex gap-2 flex-wrap mt-2"><Chip>{t.compositeTpl}</Chip></div>
                <div className={`text-xs mt-1 ${composite.missingIngredients.length ? 'text-amber-700' : 'text-slate-500'}`} data-testid="missing-ingredients">
                  {composite.missingIngredients.length ? t.missingIng(composite.missingIngredients.length, composite.missingIngredients.slice(0, 3).join(', ')) : t.allIngredients}
                </div>
              </FileCard>
            )}

            <FileCard icon={<ListPlus size={20} />} tone="bg-slate-100 text-slate-500" title={t.modifiersTitle} status="manual" t={t} id="modifiers" dim>
              <div className="text-xs text-slate-500 mt-1">{t.modifiersWhy}</div>
            </FileCard>
            <FileCard icon={<RefreshCw size={20} />} tone="bg-slate-100 text-slate-500" title={t.bulkTitle} status="later" t={t} id="bulk" dim>
              <div className="text-xs text-slate-500 mt-1">{t.bulkWhy}</div>
            </FileCard>
          </div>

          <div className="bg-white rounded-xl border border-slate-200 p-4" data-testid="branches">
            <div className="flex justify-between items-center flex-wrap gap-2 mb-2">
              <h3 className="font-semibold">{t.branches}</h3>
              <span className={`text-xs font-semibold px-2 py-0.5 rounded-full ${p.branches?.length ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-600'}`}>{p.branches?.length ? t.branchRead : t.branchDefault}</span>
            </div>
            <div className="text-sm text-slate-500 mb-2">{t.branchHint}</div>
            <table className="w-full text-sm">
              <thead><tr className="text-slate-500 bg-slate-50"><th className="p-2 w-10" /><th className="text-start p-2">{t.branchCol}</th><th className="text-start p-2">{t.branchCols}</th></tr></thead>
              <tbody>
                {branches.map((b, bi) => {
                  const main = bi === 0;
                  const on = main || pickedBranches.includes(b);
                  return (
                    <tr key={b} className="border-t border-slate-100">
                      <td className="p-2"><input type="checkbox" aria-label={b} checked={on || !!p.branchCols} disabled={main || !!p.branchCols}
                        onChange={(e) => setPickedBranches((prev) => (e.target.checked ? [...prev, b] : prev.filter((x) => x !== b)))} /></td>
                      <td className="p-2 font-semibold">{main ? <>{t.mainBranch} <Chip>{b}</Chip></> : b}</td>
                      <td className="p-2 text-xs text-slate-600" dir="ltr" style={{ textAlign: p.lang === 'ar' ? 'right' : 'left' }}>{on || p.branchCols ? `${b} Quantity` : '—'}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {!p.branches?.length && <div className="bg-amber-50 border border-amber-200 rounded-lg p-3 text-sm text-amber-900 mt-3">ℹ️ {t.branchNote}</div>}
          </div>

          <div className="bg-white rounded-xl border border-slate-200 p-4">
            <h3 className="font-semibold mb-2">{t.names}</h3>
            <div className="flex items-center gap-2 flex-wrap">
              <input value={baseName} onChange={(e) => setBaseName(e.target.value)} aria-label={t.names} data-testid="base-name" className="border border-slate-200 rounded-md px-2 py-1.5 w-56" />
              <span className="text-slate-400">←</span>
              {files.map((f) => <Chip key={f.kind}>{f.fileName}</Chip>)}
            </div>
            <div className="text-xs text-slate-500 mt-2">{t.namesHint}</div>
          </div>

          <div className="flex justify-between flex-wrap gap-2">
            <button onClick={p.onBack} className="border border-slate-200 bg-white px-4 py-2 rounded-lg flex items-center gap-2"><BackArrow size={16} /> {t.backPhase}</button>
            <div className="flex gap-2">
              <button onClick={() => void downloadAll()} disabled={!files.length} data-testid="download-all" className="border border-slate-200 bg-white px-4 py-2 rounded-lg flex items-center gap-2 font-semibold disabled:opacity-50"><Download size={16} /> {t.downloadAll}</button>
              <button onClick={() => setTab('c')} data-testid="output-next" className="bg-indigo-600 text-white font-semibold px-5 py-2 rounded-lg flex items-center gap-2">{t.nextC} <Arrow size={16} /></button>
            </div>
          </div>
        </div>
      )}

      {/* ===== B: preview ===== */}
      {tab === 'b' && (() => {
        const f = files.find((x) => x.kind === previewKind) ?? files[0];
        if (!f) return <div className="bg-white rounded-xl border border-slate-200 p-6 text-slate-500">{t.noFiles}</div>;
        const used = f.headers.map((_, c) => f.rows.some((r) => r[c] !== null));
        const cols = f.headers.map((h, c) => ({ h, c })).filter((x) => used[x.c]);
        const idx = f.rows.map((_, i) => i).filter((i) => !changedOnly || f.marks[i].some(Boolean));
        return (
          <div className="space-y-4">
            <div className="bg-white rounded-xl border border-slate-200 p-4">
              <div className="flex justify-between items-center flex-wrap gap-2 mb-3">
                <div className="flex gap-2 flex-wrap">
                  {files.map((x) => (
                    <button key={x.kind} onClick={() => setPreviewKind(x.kind)} data-testid={`preview-${x.kind}`}
                      className={`px-3 py-1.5 rounded-full text-sm border ${x === f ? 'bg-slate-900 text-white border-slate-900' : 'bg-white border-slate-200'}`}>
                      {t.fileKind[x.kind]}{x.kind === 'simple' ? ` — ${x.template.startsWith('quick') ? 'Quick' : 'Full'}` : ''} ({x.rows.length})
                    </button>
                  ))}
                </div>
                <label className="text-sm flex items-center gap-2"><input type="checkbox" checked={changedOnly} onChange={(e) => setChangedOnly(e.target.checked)} data-testid="changed-only" /> {t.changedOnly}</label>
              </div>
              <div className="flex gap-4 flex-wrap text-xs text-slate-500 mb-3">
                <span className="flex items-center gap-1"><i className="w-3 h-3 rounded bg-emerald-100 inline-block" /> {t.legendFix}</span>
                <span className="flex items-center gap-1"><i className="w-3 h-3 rounded bg-blue-100 inline-block" /> {t.legendGen}</span>
                <span>{t.legendNone}</span>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-xs" data-testid="preview-table">
                  <thead>
                    <tr className="bg-slate-50 text-slate-600">{cols.map(({ h, c }) => <th key={c} className="p-2 text-start font-semibold whitespace-pre-line align-bottom min-w-[90px]">{h}</th>)}</tr>
                  </thead>
                  <tbody>
                    {f.above.map((line, i) => (
                      <tr key={`a${i}`} className="bg-amber-50 text-slate-500">{cols.map(({ c }) => <td key={c} className="p-2">{line[c]}</td>)}</tr>
                    ))}
                    {idx.slice(0, PREVIEW_LIMIT).map((i) => (
                      <tr key={i} className="border-t border-slate-100">
                        {cols.map(({ c }) => {
                          const m = f.marks[i][c];
                          return <td key={c} className={`p-2 whitespace-nowrap ${m ? MARK_BG[m] : ''}`} data-mark={m ?? ''}>{f.rows[i][c] ?? ''}</td>;
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="text-xs text-slate-500 mt-2">{t.previewNote(Math.min(idx.length, PREVIEW_LIMIT), f.rows.length)}</div>
            </div>
            <div className="flex justify-between">
              <button onClick={() => setTab('a')} className="border border-slate-200 bg-white px-4 py-2 rounded-lg flex items-center gap-2"><BackArrow size={16} /> {t.back}</button>
              <button onClick={() => download(f)} className="bg-indigo-600 text-white font-semibold px-5 py-2 rounded-lg flex items-center gap-2"><Download size={16} /> {t.downloadThis}</button>
            </div>
          </div>
        );
      })()}

      {/* ===== C: checks ===== */}
      {tab === 'c' && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="bg-white rounded-xl border border-slate-200 p-4">
              <h3 className="font-semibold mb-2">{t.together}</h3>
              {checks.map((c) => {
                const [title, hint] = t.checks[c.id];
                const sub = c.id === 'tax' ? (plan.ready ? t.taxOk : t.taxWaiting) : c.examples.length ? `${hint ? `${hint} · ` : ''}${c.examples.join(' · ')}` : hint;
                return (
                  <div key={c.id} className="flex items-center gap-3 py-2.5 border-b border-slate-100 last:border-0" data-testid={`check-${c.id}`} data-status={c.status}>
                    <div className={`w-7 h-7 rounded-lg flex items-center justify-center font-bold shrink-0 ${c.status === 'ok' ? 'bg-emerald-50 text-emerald-700' : c.status === 'warn' ? 'bg-amber-50 text-amber-700' : 'bg-red-50 text-red-700'}`}>
                      {c.status === 'ok' ? '✓' : c.status === 'warn' ? '!' : '⛔'}
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="font-semibold text-sm">{title}</div>
                      {sub && <div className="text-xs text-slate-500 truncate">{sub}</div>}
                    </div>
                    {c.id === 'tax' && !plan.ready ? <button onClick={p.onFixTax} className="text-xs border border-slate-200 rounded px-2 py-1">{t.changeDecision}</button>
                      : c.id === 'phase3' ? <button onClick={p.onBack} className="text-xs border border-slate-200 rounded px-2 py-1">{t.view}</button>
                      : c.id === 'existing' ? <Chip tone="bg-blue-50 text-blue-700">{t.phase5}</Chip>
                      : c.id === 'ingredients' && c.count ? <button onClick={() => openPreview('composite')} className="text-xs border border-slate-200 rounded px-2 py-1">{t.view}</button>
                      : c.id !== 'tax' && <Chip tone={c.status === 'ok' ? 'bg-emerald-50 text-emerald-700' : 'bg-red-50 text-red-700'}>{c.count}</Chip>}
                  </div>
                );
              })}
            </div>
            <div className="bg-white rounded-xl border border-slate-200 p-4">
              <h3 className="font-semibold mb-2">{t.changes}</h3>
              <table className="w-full text-sm" data-testid="change-summary"><tbody>
                {!!p.skippedRows?.length && <SumRow l={t.skippedL} v={p.skippedRows.length} note={t.notCounted} tone="text-slate-400" />}
                <SumRow l={t.rowsInL} v={p.rows.length} b />
                <SumRow l={t.deletedL} v={edits.deleted.length} />
                <SumRow l={t.rowsOutL} v={files.reduce((n, f) => n + f.rows.length, 0)} b />
                <SumRow l={t.autoL} v={stats.auto} tone="text-emerald-700" />
                <SumRow l={t.acceptedL} v={stats.accepted} tone="text-emerald-700" />
                <SumRow l={t.rejectedL} v={stats.rejected} />
                <SumRow l={t.generatedL} v={stats.generated} />
              </tbody></table>
              <button onClick={downloadReport} className="mt-3 border border-slate-200 rounded-md px-3 py-1.5 text-sm font-semibold flex items-center gap-1"><Download size={14} /> {t.report}</button>
            </div>
          </div>

          {blocked
            ? <div className="bg-red-50 border border-red-200 rounded-lg p-3 text-sm text-red-800" data-testid="upload-status">⛔ <b>{t.blocked}</b> {t.blockedWhy}</div>
            : <div className="bg-emerald-50 border border-emerald-200 rounded-lg p-3 text-sm text-emerald-800" data-testid="upload-status">{t.allGood}</div>}

          <div className="flex justify-between flex-wrap gap-2">
            <button onClick={() => setTab('a')} className="border border-slate-200 bg-white px-4 py-2 rounded-lg flex items-center gap-2"><BackArrow size={16} /> {t.back}</button>
            <div className="flex gap-2">
              <button onClick={() => void downloadAll()} disabled={!files.length} className="border border-slate-200 bg-white px-4 py-2 rounded-lg flex items-center gap-2 font-semibold disabled:opacity-50"><Download size={16} /> {t.downloadAll}</button>
              <button disabled={!p.onNext} onClick={p.onNext} data-testid="to-phase-5" className="bg-indigo-600 disabled:bg-slate-300 text-white font-semibold px-5 py-2 rounded-lg flex items-center gap-2" title={t.nextPhase}><Upload size={16} /> {t.nextPhase}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

// --- Pieces ----------------------------------------------------------------------

type Texts = typeof T['ar'];

const FileCard: React.FC<{
  icon: React.ReactNode; tone: string; title: string; status: 'ok' | 'warn' | 'manual' | 'later'; t: Texts; id: string; dim?: boolean;
  onPreview?: () => void; onDownload?: () => void; children: React.ReactNode;
}> = ({ icon, tone, title, status, t, id, dim, onPreview, onDownload, children }) => (
  <div className={`border border-slate-200 rounded-xl p-3 flex items-center gap-3 ${dim ? 'opacity-60 bg-slate-50' : 'bg-white'}`} data-testid={`file-${id}`}>
    <div className={`w-11 h-11 rounded-lg flex items-center justify-center shrink-0 ${tone}`}>{icon}</div>
    <div className="flex-1 min-w-0">
      <div className="flex items-center gap-2 flex-wrap">
        <b>{title}</b>
        {status === 'ok' && <Chip tone="bg-emerald-50 text-emerald-700">{t.ready}</Chip>}
        {status === 'warn' && <Chip tone="bg-amber-50 text-amber-700">{t.needs}</Chip>}
        {status === 'manual' && <Chip>{t.manual}</Chip>}
        {status === 'later' && <Chip tone="bg-blue-50 text-blue-700">{t.afterLink}</Chip>}
      </div>
      {children}
    </div>
    {onPreview && onDownload && (
      <div className="flex gap-2 shrink-0">
        <button onClick={onPreview} className="border border-slate-200 rounded-md px-3 py-1.5 text-xs font-semibold bg-white" data-testid={`preview-btn-${id}`}>{t.preview}</button>
        <button onClick={onDownload} className="bg-indigo-600 text-white rounded-md px-3 py-1.5 text-xs font-semibold flex items-center gap-1" data-testid={`download-${id}`}><Download size={12} /> {t.download}</button>
      </div>
    )}
  </div>
);

const Chip: React.FC<{ tone?: string; children: React.ReactNode }> = ({ tone = 'bg-slate-100 text-slate-600', children }) => (
  <span className={`text-xs font-semibold px-2 py-0.5 rounded-full whitespace-nowrap ${tone}`}>{children}</span>
);

const Seg: React.FC<{ on: boolean; onClick: () => void; id: string; children: React.ReactNode }> = ({ on, onClick, id, children }) => (
  <button onClick={onClick} data-testid={id} aria-pressed={on}
    className={`px-3 py-1 rounded-md text-xs font-semibold border ${on ? 'bg-indigo-600 text-white border-indigo-600' : 'bg-white text-slate-600 border-slate-200'}`}>{children}</button>
);

const Radio: React.FC<{ on: boolean; onClick: () => void; id: string; children: React.ReactNode }> = ({ on, onClick, id, children }) => (
  <button onClick={onClick} data-testid={id} role="radio" aria-checked={on}
    className={`border rounded-lg px-3 py-1.5 text-sm flex items-center gap-2 ${on ? 'border-indigo-500 bg-indigo-50' : 'border-slate-200 bg-white'}`}>
    <span className={`w-3 h-3 rounded-full border-2 ${on ? 'border-indigo-600 bg-indigo-600' : 'border-slate-400'}`} /> {children}
  </button>
);

const Kpi: React.FC<{ n: React.ReactNode; l: string; tone?: string }> = ({ n, l, tone = 'text-slate-900' }) => (
  <div className="bg-white rounded-xl border border-slate-200 p-3">
    <div className={`text-2xl font-bold ${tone}`}>{n}</div>
    <div className="text-xs text-slate-500">{l}</div>
  </div>
);

const SumRow: React.FC<{ l: string; v: number; b?: boolean; tone?: string; note?: string }> = ({ l, v, b, tone = '', note }) => (
  <tr className="border-b border-slate-100 last:border-0"><td className={`py-2 ${note ? 'text-slate-500' : ''}`}>{l}</td><td className={`py-2 ${b ? 'font-bold' : ''} ${tone}`}>{v}{note && <span className="text-xs"> ({note})</span>}</td></tr>
);

export default OutputStep;
