/**
 * Auto Import — step 2 of the one-file pipeline: understand the file.
 *
 *   A. Sheets & source — which sheets hold products, where they came from,
 *      which row holds the headers.
 *   B. Column mapping — the Rewaa field of every column, with confidence and
 *      the reasons, editable; a confirmed mapping is saved per header set.
 *   C. Product grouping — simple / packs / variable / composite, with the
 *      few uncertain groups left to the user.
 *
 * Then phase 3 (ReviewStep): check & fix, tax.
 *
 * A menu with recipes (manufactured products) takes its own path — phase 6,
 * RecipeStep — unless the user chooses to treat it as an ordinary file.
 *
 * All decisions come from utils/core (tested there); this file only shows them
 * and records the user's edits. Output files and upload are the next phases.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CheckCircle2, AlertTriangle, FileSpreadsheet, Save, RotateCcw, ShieldCheck, ArrowLeft, ArrowRight } from 'lucide-react';
import type { FileData, LogEntry } from '../types';
import type { Language } from '../utils/translations';
import { getSheetData, sheetFirstRow } from '../services/excelService';
import { detectSource, type SourceMatch } from '../utils/core/source';
import { readProductSheet, productRows, withSkuColumn } from '../utils/core/reader';
import {
  mapColumns, setColumnField, fieldLabel, toFieldIndex, loadProfile, saveProfile,
  PICKABLE_FIELDS, HIGH_CONFIDENCE, type ColumnMapping, type TargetField, type ProfileStore, type Reason,
} from '../utils/core/mapping';
import { classifyProducts, applyDecisions, type GroupKind } from '../utils/core/classify';
import type { VatSources } from '../utils/core/tax';
import ReviewStep, { EMPTY_REVIEW, DEFAULT_TAX, type ReviewState, type TaxState } from './ReviewStep';
import OutputStep, { type BuiltOutputs } from './OutputStep';
import UploadStep, { type AccountInfo } from './UploadStep';
import AccountStep from './AccountStep';
import type { Conn } from '../services/rewaa/connect';
import { autoBranches, branchCols, branchFields, doubled, isMultiBranch, unassigned, type BranchSetup } from '../utils/core/branches';
import { isValidVatNumber } from '../utils/core/tax';
import { clientKey } from '../utils/core/learning';
import { withoutCodeDecisions, groupFindings, readiness, NO_DECISIONS, type CheckRun } from '../utils/core/review';
import { detectRecipes, type RecipeFile } from '../utils/core/recipes';
import RecipeStep from './RecipeStep';
import { aliasesFor, recordAlias } from '../utils/core/learning';
import { loadLearning, updateLearning } from '../services/learningStore';
import { arPlural, arRows, arProducts, enCount } from '../utils/core/plural';
import { newRun, addRuleStats, errorShape, addError, type BehaviorRun, type Phase } from '../utils/core/behavior';
import { saveRun, appVersion, randomId } from '../services/behaviorStore';
import type { UploadResult } from '../utils/core/upload';
import type { RejectGroup } from '../utils/core/learning';

interface Props {
  fileData?: FileData | null;
  addLog: (msg: string, type?: LogEntry['type']) => void;
  onReset?: () => void;
  language?: Language;
  /** VAT numbers from the Zoho task / platform (extension, phase 5). */
  vatSources?: VatSources;
  /** Branch names from the platform settings page (extension, phase 5). */
  branches?: readonly string[];
  /** Set when the file came from the OCR tool's "Send to Auto Import" (prototype approved 2026-12-22, kept outside the repo in ../design/ocr-handoff-prototype.html). */
  origin?: { kind: 'ocr'; products: number };
  /** Back to the OCR tool, its results kept. */
  onBackToOcr?: () => void;
}

interface SheetState {
  name: string;
  source: SourceMatch;
  headers: string[];
  rows: unknown[][];
  headerRow: number;
  /** Row in the file where the sheet's used range starts (0 = A1). */
  firstRow: number;
  /** Row in the file of each data row. */
  sourceRows: number[];
  mapping: ColumnMapping[];
  autoMapping: ColumnMapping[];
  included: boolean;
  /** A multi-branch merchant: sheet column → branch index (quantity, and price when prices differ). */
  colBranch: Record<number, number>;
  /** The branch setup `colBranch` was guessed for. */
  branchKey: string;
}

/** localStorage, failing quietly (private mode, quota). */
const STORE: ProfileStore = {
  get: (k) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* ignore */ } },
};

const T = {
  ar: {
    noFile: 'ارفع ملف المنتجات من الأعلى — والأداة تتعرف عليه وتربط أعمدته وتقسّم منتجاته.',
    fromOcr: 'مستخرج من OCR',
    fromOcrWhy: 'البيانات مقروءة من صور، فراجعها في خطوة الفحص قبل الرفع، خصوصاً الأسعار والأسماء.',
    backToOcr: 'رجوع لـ OCR',
    tabA: 'أ. الشيتات والمصدر', tabB: 'ب. ربط الأعمدة', tabC: 'ج. تقسيم المنتجات',
    sheets: (n: number, k: number) => `${arPlural(n, { zero: 'ولا شيت', one: 'شيت واحد', two: 'شيتين', few: '{n} شيتات', many: '{n} شيت' })} — ${k} فيها منتجات.`,
    wipeTitle: (n: number) => `عندك ${arPlural(n, { zero: 'ولا تعديل', one: 'تعديل أو قرار واحد', two: 'تعديلين أو قرارين', few: '{n} تعديلات أو قرارات', many: '{n} تعديل أو قرار' })} في المرحلة 3`,
    wipeBody: (a: number, b: number) => `هذا التغيير يغيّر أي صفوف تُعتبر منتجات (${a.toLocaleString('en')} ← ${b.toLocaleString('en')})، فالتعديلات والحذف والقرارات اللي سويتها بتنمسح وتبدأ المراجعة من جديد.`,
    wipeYes: 'غيّر وامسح التعديلات', wipeNo: 'إلغاء',
    pendingShort: (n: number) => `باقي ${arPlural(n, { zero: 'ولا قرار', one: 'قرار واحد', two: 'قرارين', few: '{n} قرارات', many: '{n} قرار' })}`,
    products: (n: number) => arProducts(n), skippedShort: (n: number) => arPlural(n, { zero: 'ولا صف قالب فاضي', one: 'صف قالب فاضي بنتجاهله', two: 'صفّين قالب فاضيين بنتجاهلهم', few: '{n} صفوف قالب فاضية بنتجاهلها', many: '{n} صف قالب فاضي بنتجاهله' }),
    headerRow: 'صف العناوين', rows: 'المنتجات', confidence: 'الثقة', source: 'المصدر',
    notProducts: 'ليس منتجات', row: 'الصف',
    mapped: 'عمود انربط', high: 'ثقة عالية', review: 'راجعها', ignored: 'متجاهلة',
    column: 'عمود العميل', samples: 'أمثلة من الملف', field: 'حقل رواء', why: 'ليش؟', ignore: '— تجاهل —',
    required: 'الحقول المطلوبة', missing: (n: number) => `ناقص في ${arRows(n)}`, notMapped: 'غير مربوط', skuGenerated: 'ما فيه عمود، الأداة بتولّده لكل منتج', skuEmpty: (n: number) => `فاضي في ${arRows(n)}، الأداة بتولّدها`,
    skipped: (n: number) => `تم تجاهل ${arRows(n)} ما فيها اسم ولا SKU ولا باركود (صفوف فاضية في القالب) — لو هي منتجات، اربط عمود الاسم صح.`,
    save: 'احفظ الربط', reset: 'رجّع التلقائي', saved: 'تم حفظ الربط — الملف الجاي بنفس الأعمدة ينربط لحاله.',
    savedBadge: 'ربط محفوظ لهذه الأعمدة', sheet: 'الشيت',
    simple: 'بسيط', packs: 'بسيط مع حزم', variable: 'متعدد', variants: 'متغير', composite: 'مركّب', uncertain: 'تحتاج قرارك',
    decide: 'الأداة مو متأكدة — اختر', variableGroups: 'المنتجات المتعددة',
    allSimple: 'ارفع كل المنتجات كمنتجات بسيطة',
    allSimpleOff: 'مطفي — الأداة تقسّم المنتجات بسيط / متعدد / حزم / مركّب. لو فعّلته: كل صف منتج بسيط باسمه وسعره وSKU حقه، وما فيه منتجات متعددة.',
    allSimpleOn: 'مفعّل — كل صف منتج بسيط باسمه الكامل وسعره وSKU حقه. الحزم والمركّب ما تتأثر.',
    allSimpleNote: (g: number, r: number) => `ℹ ${g} ${g === 1 ? 'مجموعة كانت متعددة' : 'مجموعات كانت متعددة'} (${arRows(r)}) صارت منتجات بسيطة. لو الصفوف بنفس الاسم، يضاف الخيار للاسم.`,
    wasVariable: 'كانت متعددة — صارت بسيطة', asVariable: 'متعدد', asSimple: 'بسيط',
    nSimple: (n: number) => `${n} منتجات بسيطة`, yourChoice: 'قرارك', packsList: 'بسيط مع حزم', compositeList: 'المنتجات المركّبة',
    more: (n: number) => `+ ${n} أخرى`, next: 'التالي', back: 'رجوع', nextPhase: 'التالي: الفحص والإصلاح',
    branchesN: (n: number) => (n > 1 ? `${n} فروع` : 'فرع واحد'), noAccount: 'بدون حساب', branchPending: 'حدّد فرع كل عمود كمية',
    branch: 'الفرع', pickBranch: 'اختر الفرع', allBranches: (n: number) => `كل الفروع (${n})`, allBranchesOne: 'موحّدة',
    whichBranch: (c: string) => `عمود «${c}» لأي فرع؟`, whichBranchWhy: 'لازم تختار قبل ما تكمل. الفروع اللي ما لها عمود كميتها 0.',
    branchTwice: (c: string) => `عمود «${c}» على نفس الفرع مع عمود ثاني — اختر فرع غيره.`,
    phases: [['الحساب', ''], ['فهم الملف', 'الشيتات · الأعمدة · التقسيم'], ['الفحص والإصلاح', 'القواعد + الضريبة'], ['المراجعة', 'الملفات الناتجة'], ['الرفع', 'والنتيجة']],
    recipeBanner: 'الملف فيه وصفات (منتجات مصنّعة بمكوناتها).', recipeOpen: 'افتح مسار المنتجات المصنّعة',
    how: 'كيف قسّمت؟',
    howList: ['أعمدة مكونات → مركّب', 'صف منتج تحته صفوف خيار (سلة) → متعدد', 'عمود خيار فيه قيمة → متعدد', 'أعمدة حزمة → بسيط مع حزم', 'نفس الاسم + كلمة حجم أو حار/بارد → متعدد', 'غير كذا → بسيط'],
    kinds: { simple: 'منتجات بسيطة', variable: 'منتج متعدد', packs: 'بسيط مع حزم', composite: 'مركّب' } as Record<GroupKind, string>,
  },
  en: {
    noFile: 'Upload a product file above — the tool identifies it, maps its columns and groups its products.',
    fromOcr: 'Extracted by OCR',
    fromOcrWhy: 'The data was read from images: check it in the review step before uploading, prices and names above all.',
    backToOcr: 'Back to OCR',
    tabA: 'A. Sheets & source', tabB: 'B. Column mapping', tabC: 'C. Product grouping',
    sheets: (n: number, k: number) => `${enCount(n, 'sheet')} — ${k} with products.`,
    wipeTitle: (n: number) => `You have ${enCount(n, 'edit or decision', 'edits or decisions')} in phase 3`,
    wipeBody: (a: number, b: number) => `This change alters which rows are products (${a.toLocaleString('en')} → ${b.toLocaleString('en')}), so your edits, deletions and decisions will be wiped and the review starts over.`,
    wipeYes: 'Change and wipe edits', wipeNo: 'Cancel',
    pendingShort: (n: number) => `${enCount(n, 'decision')} left`,
    products: (n: number) => enCount(n, 'product'), skippedShort: (n: number) => `${enCount(n, 'empty template row')} left out`,
    headerRow: 'Header row', rows: 'Products', confidence: 'Confidence', source: 'Source',
    notProducts: 'Not products', row: 'Row',
    mapped: 'columns mapped', high: 'high confidence', review: 'to review', ignored: 'ignored',
    column: 'Client column', samples: 'Samples', field: 'Rewaa field', why: 'Why?', ignore: '— ignore —',
    required: 'Required fields', missing: (n: number) => `missing in ${enCount(n, 'row')}`, notMapped: 'not mapped', skuGenerated: 'no column — the tool will generate one per product', skuEmpty: (n: number) => `empty in ${enCount(n, 'row')} — the tool will generate them`,
    skipped: (n: number) => `${enCount(n, 'row')} with no name, SKU or barcode were skipped (empty template rows) — if they are products, map the name column.`,
    save: 'Save mapping', reset: 'Reset to automatic', saved: 'Mapping saved — the next file with these columns maps itself.',
    savedBadge: 'Saved mapping for these columns', sheet: 'Sheet',
    simple: 'Simple', packs: 'Simple with packs', variable: 'Variable', variants: 'variants', composite: 'Composite', uncertain: 'Need your decision',
    decide: 'The tool is not sure — choose', variableGroups: 'Variable products',
    allSimple: 'Upload every product as a simple product',
    allSimpleOff: 'Off — the tool splits products into simple / variable / packs / composite. On: every row is a simple product with its own name, price and SKU; no variable products.',
    allSimpleOn: 'On — every row is a simple product with its full name, price and SKU. Packs and composites are not affected.',
    allSimpleNote: (g: number, r: number) => `ℹ ${enCount(g, 'variable group')} (${enCount(r, 'row')}) became simple products. Rows sharing one name get the option added to the name.`,
    wasVariable: 'Were variable — now simple', asVariable: 'Variable', asSimple: 'Simple',
    nSimple: (n: number) => enCount(n, 'simple product'), yourChoice: 'your choice', packsList: 'Simple with packs', compositeList: 'Composite products',
    more: (n: number) => `+ ${n} more`, next: 'Next', back: 'Back', nextPhase: 'Next: check & fix',
    branchesN: (n: number) => (n > 1 ? `${n} branches` : 'one branch'), noAccount: 'no account', branchPending: 'pick each quantity column’s branch',
    branch: 'Branch', pickBranch: 'Pick the branch', allBranches: (n: number) => `all branches (${n})`, allBranchesOne: 'one for all',
    whichBranch: (c: string) => `Which branch is column “${c}” for?`, whichBranchWhy: 'Pick one to go on. Branches with no column start at 0.',
    branchTwice: (c: string) => `Column “${c}” is on the same branch as another column — pick another branch.`,
    phases: [['Account', ''], ['Understand', 'sheets · columns · grouping'], ['Check & fix', 'rules + tax'], ['Review', 'output files'], ['Upload', 'and result']],
    recipeBanner: 'The file holds recipes (manufactured products with ingredients).', recipeOpen: 'Open the manufactured-products path',
    how: 'How were they grouped?',
    howList: ['Ingredient columns → composite', 'Product row with option rows below (Salla) → variable', 'An option column with a value → variable', 'Pack columns → simple with packs', 'Same name + size or hot/cold word → variable', 'Otherwise → simple'],
    kinds: { simple: 'Simple products', variable: 'One variable product', packs: 'Simple with packs', composite: 'Composite' } as Record<GroupKind, string>,
  },
};

const REASON_TEXT: Record<Reason, { ar: string; en: string; tone: string }> = {
  header: { ar: 'اسم العمود', en: 'header', tone: 'bg-blue-50 text-blue-700' },
  'header-close': { ar: 'اسم العمود (قريب)', en: 'header (close)', tone: 'bg-blue-50 text-blue-700' },
  template: { ar: 'قالب رواء', en: 'Rewaa template', tone: 'bg-violet-50 text-violet-700' },
  saved: { ar: 'ربط محفوظ', en: 'saved', tone: 'bg-violet-50 text-violet-700' },
  learned: { ar: '🧠 تعلّمته الأداة', en: '🧠 learned', tone: 'bg-indigo-50 text-indigo-700' },
  manual: { ar: 'اختيارك', en: 'your choice', tone: 'bg-violet-50 text-violet-700' },
  numbered: { ar: 'عمود مرقّم', en: 'numbered column', tone: 'bg-blue-50 text-blue-700' },
  numbers: { ar: 'أرقام', en: 'numbers', tone: 'bg-emerald-50 text-emerald-700' },
  'barcode-digits': { ar: '8–14 رقم = باركود', en: '8–14 digits = barcode', tone: 'bg-emerald-50 text-emerald-700' },
  urls: { ar: 'روابط', en: 'URLs', tone: 'bg-emerald-50 text-emerald-700' },
  'tax-codes': { ar: 'رموز ضريبة', en: 'tax codes', tone: 'bg-emerald-50 text-emerald-700' },
  'yes-no': { ar: 'نعم/لا', en: 'yes/no', tone: 'bg-emerald-50 text-emerald-700' },
  'arabic-text': { ar: 'نص عربي', en: 'Arabic text', tone: 'bg-emerald-50 text-emerald-700' },
  'english-text': { ar: 'نص إنجليزي', en: 'English text', tone: 'bg-emerald-50 text-emerald-700' },
  'unique-values': { ar: 'قيم مميزة', en: 'unique values', tone: 'bg-emerald-50 text-emerald-700' },
  empty: { ar: 'عمود فاضي', en: 'empty column', tone: 'bg-slate-100 text-slate-600' },
  'row-number': { ar: 'ترقيم تسلسلي', en: 'row numbers', tone: 'bg-slate-100 text-slate-600' },
  unknown: { ar: 'ما عرفته', en: 'not recognised', tone: 'bg-slate-100 text-slate-600' },
};

const REQUIRED: TargetField[] = ['name', 'retail_price', 'sku', 'category'];
const LIST_LIMIT = 25;

function buildSheet(workbook: unknown, name: string): SheetState {
  const raw = getSheetData(workbook, name, true) as unknown[][];
  const source = detectSource(name, raw);
  const sheet = readProductSheet(raw);
  // Row numbers in the report and the note match Excel, even when the sheet does not start at row 1.
  const first = sheetFirstRow(workbook, name);
  const saved = loadProfile(STORE, sheet.headers);
  // Column names learned from the user's corrections in earlier files (phase 7).
  const learned = aliasesFor(loadLearning(), sheet.headers) as Record<string, TargetField>;
  const autoMapping = mapColumns(sheet.headers, sheet.rows, { fromTemplate: source.source === 'rewaa-template', learned });
  const mapping = saved ? mapColumns(sheet.headers, sheet.rows, { saved }) : autoMapping;
  return {
    name, source, headers: sheet.headers, rows: sheet.rows, headerRow: sheet.headerRow, firstRow: first, sourceRows: first ? sheet.sourceRows.map((r) => r + first) : sheet.sourceRows,
    mapping, autoMapping, included: source.source !== 'not-products' && sheet.rows.length > 0, colBranch: {}, branchKey: '',
  };
}

/** One behavior run per loaded file: a remount (another tab, StrictMode) keeps it. */
const runsByFile = new WeakMap<object, BehaviorRun>();
/** Adds the time spent in the current phase to the run and restarts the clock. */
function flushPhase(run: BehaviorRun | null, entered: { phase: Phase; at: number }): void {
  if (!run) return;
  const now = Date.now();
  run.phases[entered.phase] = Math.round(((run.phases[entered.phase] ?? 0) + (now - entered.at) / 1000) * 10) / 10;
  entered.at = now;
  saveRun(run);
}

const pct = (x: number) => `${Math.round(x * 100)}%`;

const AutoImportTab: React.FC<Props> = ({ fileData, addLog, language = 'en', vatSources: vatProp, branches: branchesProp, origin, onBackToOcr }) => {
  const lang: 'ar' | 'en' = language === 'ar' ? 'ar' : 'en';
  const t = T[lang];
  const [sheets, setSheets] = useState<SheetState[]>([]);
  const [step, setStep] = useState<'a' | 'b' | 'c'>('a');
  const [activeSheet, setActiveSheet] = useState(0);
  const [decisions, setDecisions] = useState<Map<string, GroupKind>>(new Map());
  /** "Upload every product as simple": a choice for the whole file. */
  const [allSimple, setAllSimple] = useState(false);
  const [phase, setPhase] = useState<1 | 2 | 3 | 4 | 5>(2);
  /** Phase 1: the merchant's account, read before the file (extension). Kept across files. */
  const [conn, setConn] = useState<Conn | null>(null);
  const connRef = useRef<Conn | null>(null);
  connRef.current = conn;
  /** The merchant's branches and whether prices are the same in all (default on). */
  const [setup, setSetup] = useState<BranchSetup | null>(null);
  /** Phase 4's files as built now — phase 5 uploads them. */
  const [outputs, setOutputs] = useState<BuiltOutputs | null>(null);
  /** What phase 5 read from the account (VAT numbers, branches). */
  const [account, setAccount] = useState<AccountInfo | null>(null);
  /** Something runs on the platform: the phases are locked. */
  const [busy, setBusy] = useState(false);
  const [seen5, setSeen5] = useState(false);
  useEffect(() => { if (phase === 5) setSeen5(true); }, [phase]);
  const vatSources = useMemo(
    () => (account ? { ...vatProp, task: account.taskVat || vatProp?.task, platform: account.platformVat || vatProp?.platform } : vatProp),
    [account, vatProp],
  );
  const branches = setup?.codes.length ? setup.codes : account?.branches.length ? account.branches : branchesProp;
  const onConn = (c: Conn) => {
    setConn(c);
    setSetup({ codes: [...c.branches], samePrices: true });
    setAccount({ taskVat: isValidVatNumber(c.task.vat) ? c.task.vat : '', platformVat: isValidVatNumber(c.platformVat) ? c.platformVat : '', branches: c.branches, client: clientKey(c.task.email) });
  };
  const multiFields = useMemo(() => branchFields(setup), [setup]);
  /** Phase 3's latest check result, per sheet — phase 4 builds the files from it. */
  const [runs, setRuns] = useState<Record<number, CheckRun>>({});
  const [reviewTab, setReviewTab] = useState<'a' | 'c'>('a');
  /** Phase 3 edits and decisions, per sheet. */
  const [reviews, setReviews] = useState<Record<number, ReviewState>>({});
  // Phase 4 rebuilds the files whenever it opens; anything changed before it
  // (mapping, phase 3 edits and decisions, tax, product kinds) drops the built
  // files, so phase 5 can only upload what phase 4 last showed.
  /** A new mapping can change which rows are products and whether a SKU column is added: phase 3's row-based edits start over, and files built from the old rows are dropped. */
  const dropReview = (i: number) => { setReviews((prev) => { const next = { ...prev }; delete next[i]; return next; }); setOutputs(null); };
  /** A mapping change that would wipe phase 3 work, waiting for the user's OK. */
  const [wipeAsk, setWipeAsk] = useState<{ next: ColumnMapping[]; work: number; before: number; after: number; done?: () => void } | null>(null);
  const [tax, setTax] = useState<TaxState>(DEFAULT_TAX);
  /** The behavior log's run for this file, and when the current phase started. */
  const behavior = useRef<BehaviorRun | null>(null);
  const entered = useRef<{ phase: Phase; at: number }>({ phase: 2, at: Date.now() });
  /** A recipe file found in the workbook (phase 6) and whether its path is open. */
  const [recipes, setRecipes] = useState<RecipeFile | null>(null);
  const [recipeMode, setRecipeMode] = useState(false);

  useEffect(() => {
    if (!fileData?.workbook) { setSheets([]); return; }
    try {
      const built = fileData.sheets.map((n) => buildSheet(fileData.workbook, n));
      setSheets(built);
      const rec = detectRecipes(fileData.sheets.map((n) => ({ name: n, rows: getSheetData(fileData.workbook, n, true) as unknown[][] })));
      setRecipes(rec);
      setRecipeMode(!!rec);
      if (rec) addLog(`${fileData.name}: ${rec.products.length} manufactured products (recipes)`, 'info');
      setStep('a');
      setPhase(2);
      setDecisions(new Map());
      setAllSimple(false);
      setReviews({});
      setRuns({});
      setTax(DEFAULT_TAX);
      setOutputs(null);
      // The account read in phase 1 stays for the next file.
      if (!connRef.current) setAccount(null);
      setSeen5(false);
      const first = built.findIndex((s) => s.included);
      setActiveSheet(first >= 0 ? first : 0);
      // Behavior log: the previous file's last phase keeps its time; then a new run
      // per file (numbers only — see utils/core/behavior.ts).
      if (behavior.current !== runsByFile.get(fileData)) flushPhase(behavior.current, entered.current);
      let run = runsByFile.get(fileData);
      if (!run) {
        run = newRun(randomId(), new Date(), appVersion());
        const inc = built.filter((s) => s.included);
        run.sheets = inc.length;
        run.rows = inc.reduce((n, s) => n + s.rows.length, 0);
        runsByFile.set(fileData, run);
      }
      behavior.current = run;
      entered.current = { phase: 2, at: Date.now() };
      saveRun(run);
      addLog(`${fileData.name}: ${built.filter((s) => s.included).length}/${built.length} sheets with products`, 'info');
    } catch (e) {
      addLog(`Auto Import: ${(e as Error).message}`, 'error');
    }
    // Re-read only when the file changes; addLog is a fresh function every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fileData]);

  const included = sheets.map((s, i) => ({ s, i })).filter((x) => x.s.included);
  const current = sheets[activeSheet];
  // The rows that are products: a template's pre-filled rows (no name, SKU or
  // barcode) are skipped. Follows the mapping, so a corrected column counts.
  const product = useMemo(() => {
    if (!current) return null;
    const fields = toFieldIndex(current.mapping);
    const kept = productRows(current.rows, current.sourceRows, fields);
    // No SKU column: an empty one is added so the checks generate every SKU.
    return { ...kept, ...withSkuColumn(current.headers, kept.rows, fields) };
  }, [current]);
  // Products of the file's other sheets: a composite sheet's ingredients are
  // usually the raw-materials sheet next to it (phase 4's ingredient check).
  const siblings = useMemo(() => sheets.flatMap((s, i) => {
    if (i === activeSheet || !s.included) return [];
    const f = toFieldIndex(s.mapping);
    const skuCol = f.sku?.[0]; const nameCol = f.name?.[0];
    if (skuCol === undefined) return [];
    // Products only: a template's pre-filled rows are not materials.
    return productRows(s.rows, s.sourceRows, f).rows.map((r) => ({ sku: r[skuCol], name: nameCol === undefined ? null : r[nameCol] }));
  }), [sheets, activeSheet]);
  const siblingSkus = useMemo(() => siblings.map((s) => s.sku), [siblings]);
  // A new mapping keeps phase 3's work when the rows and columns stay the same
  // (edits are keyed by row and column); otherwise the work is wiped — after a
  // warning when there is any.
  const shapeOf = (mapping: ColumnMapping[]) => {
    const f = toFieldIndex(mapping);
    const k = productRows(current!.rows, current!.sourceRows, f);
    return { key: `${k.sourceRows.join(',')}|${withSkuColumn(current!.headers, [], f).headers.length}`, count: k.rows.length };
  };
  const applyMapping = (next: ColumnMapping[], keepReview: boolean) => {
    setDecisions(new Map());
    if (keepReview) {
      setOutputs(null);
      setReviews((prev) => (prev[activeSheet] ? { ...prev, [activeSheet]: { ...prev[activeSheet], decisions: withoutCodeDecisions(prev[activeSheet].decisions) } } : prev));
    } else dropReview(activeSheet);
    updateSheet(activeSheet, { mapping: next });
    // The tax column may now point at other rows: ask about "out of scope" again.
    setTax((prev) => (prev.explicitOos ? { ...prev, explicitOos: undefined } : prev));
  };
  const changeMapping = (next: ColumnMapping[], done?: () => void) => {
    if (!current) return;
    const rv = reviews[activeSheet];
    const work = rv ? Object.keys(rv.edits.cells).length + rv.edits.deleted.length + Object.keys(rv.decisions.rows).length + Object.keys(rv.decisions.rules).length : 0;
    const a = shapeOf(current.mapping);
    const b = shapeOf(next);
    if (a.key === b.key || !work) { applyMapping(next, a.key === b.key); done?.(); return; }
    setWipeAsk({ next, work, before: a.count, after: b.count, done });
  };
  // Each sheet's real product count, shown on its card from the start.
  // Decisions still open in phase 3, over the included sheets already checked.
  const pending3 = useMemo(() => sheets.reduce((sum, s, i) => (s.included && runs[i]
    ? sum + readiness(groupFindings(runs[i]), 0, undefined, reviews[i]?.decisions ?? NO_DECISIONS).pending : sum), 0), [sheets, runs, reviews]);
  const sheetCounts = useMemo(() => sheets.map((s) => (s.source.source === 'not-products'
    ? null : productRows(s.rows, s.sourceRows, toFieldIndex(s.mapping)))), [sheets]);

  const classification = useMemo(() => {
    if (!current || !product) return null;
    const base = classifyProducts(product.rows, toFieldIndex(current.mapping), current.headers);
    const nameIdx = current.mapping.find((m) => m.field === 'name')?.index;
    const nameOf = (r: number) => (nameIdx === undefined ? '' : String(product.rows[r]?.[nameIdx] ?? ''));
    const mine = new Map<number, GroupKind>();
    for (const [k, v] of decisions) {
      const [sheet, gi] = k.split(':');
      if (Number(sheet) === activeSheet) mine.set(Number(gi), v);
    }
    return { base, applied: applyDecisions(base, mine, nameOf, { allSimple }) };
  }, [current, product, decisions, activeSheet, allSimple]);

  const variableRows = useMemo(
    () => new Set(classification?.applied.groups.filter((g) => g.kind === 'variable').flatMap((g) => g.rows) ?? []),
    [classification],
  );
  const fieldIndex = useMemo(() => product?.fields ?? {}, [product]);
  // Each sheet's branch columns, guessed once per branch setup (names in the headers).
  const setupKey = setup ? `${setup.codes.join('|')}#${setup.samePrices}` : '';
  useEffect(() => {
    if (!sheets.length || sheets.every((s) => s.branchKey === setupKey)) return;
    setSheets((prev) => prev.map((s) => {
      if (s.branchKey === setupKey) return s;
      const g = setup ? autoBranches(s.mapping, setup, conn?.branchNames ?? []) : { mapping: s.mapping, colBranch: {} };
      return { ...s, mapping: g.mapping, colBranch: g.colBranch, branchKey: setupKey };
    }));
    setOutputs(null);
  // Re-link branch columns only when the branch list / same-prices choice or the sheets change;
  // setup and conn are read fresh through setupKey, which is built from them.
  }, [setupKey, sheets]); // eslint-disable-line react-hooks/exhaustive-deps
  /** Branch columns still to settle, over the included sheets: phases 3–5 wait. */
  const branchIssues = useMemo(() => sheets.reduce((n, s) => {
    if (!s.included) return n;
    const f = toFieldIndex(s.mapping);
    return n + unassigned(f, s.colBranch, setup).length + doubled(f, s.colBranch, setup).length;
  }, 0), [sheets, setup]);
  const outBranchCols = useMemo(() => (current ? branchCols(fieldIndex, current.colBranch, setup) : undefined), [current, fieldIndex, setup]);
  const setColBranch = (col: number, b: number | null) => {
    const next = { ...current!.colBranch };
    if (b === null) delete next[col]; else next[col] = b;
    updateSheet(activeSheet, { colBranch: next });
    setOutputs(null);
  };
  // A new mapping or grouping makes this sheet's saved check results stale.
  // Moving to another sheet keeps every sheet's results (and so its open decisions).
  const runInputs = useRef<number | null>(null);
  useEffect(() => {
    const same = runInputs.current === activeSheet;
    runInputs.current = activeSheet;
    if (same) setRuns((prev) => { if (!(activeSheet in prev)) return prev; const next = { ...prev }; delete next[activeSheet]; return next; });
    // Only a change of this sheet's inputs counts; activeSheet is read, not watched.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fieldIndex, variableRows]);

  // --- Behavior log ---------------------------------------------------------
  /** Time in the phase being left; the furthest phase reached. */
  useEffect(() => {
    const run = behavior.current;
    if (!run || phase === 1) return;
    const prev = entered.current;
    if (prev.phase !== phase) {
      flushPhase(run, prev);
      entered.current = { phase, at: Date.now() };
    }
    if (phase > run.reached) run.reached = phase;
    saveRun(run);
  }, [phase]);
  /** The phase the user is in when the page closes, hides or the tab is left keeps its time. */
  useEffect(() => {
    const flush = () => flushPhase(behavior.current, entered.current);
    const onHide = () => { if (document.visibilityState === 'hidden') flush(); };
    window.addEventListener('pagehide', flush);
    document.addEventListener('visibilitychange', onHide);
    return () => { window.removeEventListener('pagehide', flush); document.removeEventListener('visibilitychange', onHide); flush(); };
  }, []);
  /** What the checks found and what the user decided, over the included sheets checked. */
  useEffect(() => {
    const run = behavior.current;
    if (!run) return;
    run.rules = {}; run.blocks = {};
    sheets.forEach((s, i) => { if (s.included && runs[i]) addRuleStats(run, groupFindings(runs[i]), reviews[i]?.decisions ?? NO_DECISIONS); });
    saveRun(run);
  }, [runs, reviews, sheets]);
  useEffect(() => {
    const run = behavior.current;
    if (!run || !outputs) return;
    run.nameless = outputs.nameless ?? 0;
    run.skippedRows = outputs.skipped ?? 0;
    // The tax (incl. an unanswered "out of scope" question) comes from phase 3: see onTaxSeen.
    saveRun(run);
  }, [outputs]);
  /** Errors while Auto Import is open: type and place only. */
  useEffect(() => {
    const note = (e: unknown) => { const run = behavior.current; if (run) { addError(run, errorShape(e, entered.current.phase)); saveRun(run); } };
    const onError = (e: ErrorEvent) => note(e.error);
    const onReject = (e: PromiseRejectionEvent) => note(e.reason);
    window.addEventListener('error', onError);
    window.addEventListener('unhandledrejection', onReject);
    return () => { window.removeEventListener('error', onError); window.removeEventListener('unhandledrejection', onReject); };
  }, []);
  const log = useCallback((msg: string, type?: LogEntry['type']) => {
    const run = behavior.current;
    if (type === 'error' && run) { addError(run, { phase: entered.current.phase, where: 'log', type: 'Error' }); saveRun(run); }
    addLog(msg, type);
  }, [addLog]);
  const onTaxSeen = useCallback((seen: { registered: boolean; oosRows: number; chosen?: 'oos' | 's' }) => {
    const run = behavior.current;
    if (!run) return;
    run.tax = { registered: seen.registered, ...(seen.oosRows ? { explicitOos: { rows: seen.oosRows, ...(seen.chosen ? { chosen: seen.chosen } : {}) } } : {}) };
    saveRun(run);
  }, []);
  const onUploaded = (r: UploadResult, groups: readonly RejectGroup[]) => {
    const run = behavior.current;
    if (!run) return;
    if (!r.dry) run.mode = 'upload';
    run.upload = {
      outcome: r.outcome, dry: !!r.dry, rejected: r.rejected,
      known: groups.filter((g) => g.status === 'known').length, newMessages: groups.filter((g) => g.status === 'new').length,
    };
    if (r.nameless !== undefined) run.nameless = r.nameless;
    saveRun(run);
  };

  const updateSheet = (i: number, patch: Partial<SheetState>) =>
    setSheets((prev) => prev.map((s, j) => (j === i ? { ...s, ...patch } : s)));

  if (!fileData || sheets.length === 0) {
    // Phase 1 comes first: the account (extension), then the file.
    return (
      <div className="space-y-4">
        <AccountStep lang={lang} addLog={addLog} conn={conn} onConn={onConn} setup={setup} onSetup={setSetup} hasFile={false} onNext={() => setPhase(2)} />
        <div className="bg-white rounded-xl border border-slate-200 p-10 text-center text-slate-500" data-testid="auto-import-empty">
          <FileSpreadsheet className="mx-auto mb-3 text-slate-300" size={40} />
          {t.noFile}
        </div>
      </div>
    );
  }

  const Arrow = lang === 'ar' ? ArrowLeft : ArrowRight;
  const BackArrow = lang === 'ar' ? ArrowRight : ArrowLeft;

  const SheetPicker = () => included.length > 1 ? (
    <div className="flex items-center gap-2 text-sm">
      <span className="text-slate-500">{t.sheet}:</span>
      <select aria-label={t.sheet} className="border border-slate-200 rounded-md px-2 py-1" value={activeSheet} onChange={(e) => setActiveSheet(Number(e.target.value))} data-testid="sheet-picker">
        {included.map(({ s, i }) => <option key={i} value={i}>{s.name}</option>)}
      </select>
    </div>
  ) : null;

  if (recipes && recipeMode) {
    return (
      <RecipeStep lang={lang} addLog={addLog} fileName={fileData.name} file={recipes} onBusy={setBusy} onExit={() => setRecipeMode(false)} />
    );
  }

  return (
    <div className="space-y-4" data-testid="auto-import">
      {wipeAsk && (
        <div className="fixed inset-0 bg-black/30 z-50 flex items-center justify-center p-4" data-testid="wipe-ask">
          {/* A real dialog: focus starts on Cancel and stays inside; Escape cancels. */}
          <div role="dialog" aria-modal="true" aria-labelledby="wipe-title" aria-describedby="wipe-body" className="bg-white rounded-xl shadow-xl p-5 max-w-lg w-full"
            onKeyDown={(e) => {
              if (e.key === 'Escape') { e.preventDefault(); setWipeAsk(null); return; }
              if (e.key !== 'Tab') return;
              const btns = [...e.currentTarget.querySelectorAll('button')];
              const at = btns.indexOf(document.activeElement as HTMLButtonElement);
              e.preventDefault();
              btns[(at + (e.shiftKey ? btns.length - 1 : 1)) % btns.length]?.focus();
            }}>
            <h3 id="wipe-title" className="font-semibold mb-2">⚠️ {t.wipeTitle(wipeAsk.work)}</h3>
            <p id="wipe-body" className="text-sm text-slate-700">{t.wipeBody(wipeAsk.before, wipeAsk.after)}</p>
            <div className="flex gap-2 mt-4">
              <button autoFocus className="border border-slate-200 rounded-lg px-4 py-2 font-semibold" data-testid="wipe-no" onClick={() => setWipeAsk(null)}>{t.wipeNo}</button>
              <button className="border border-red-300 text-red-700 bg-white font-semibold rounded-lg px-4 py-2 hover:bg-red-50" data-testid="wipe-yes"
                onClick={() => { applyMapping(wipeAsk.next, false); wipeAsk.done?.(); setWipeAsk(null); }}>{t.wipeYes}</button>
            </div>
          </div>
        </div>
      )}
      {recipes && !busy && (
        <div className="bg-violet-50 border border-violet-200 rounded-lg p-3 text-sm text-violet-900 flex justify-between items-center flex-wrap gap-2" data-testid="recipe-banner">
          <span>🍽 {t.recipeBanner}</span>
          <button onClick={() => setRecipeMode(true)} className="border border-violet-300 bg-white rounded-md px-3 py-1 font-semibold">{t.recipeOpen}</button>
        </div>
      )}
      {origin?.kind === 'ocr' && (
        <div className="bg-indigo-50 border border-indigo-200 rounded-xl p-3 text-sm flex gap-3 items-start" data-testid="ocr-origin">
          <span className="text-lg" aria-hidden="true">📷</span>
          <div className="flex-1">
            <b className="text-slate-800">{t.fromOcr}: <bdi>{fileData.name}</bdi> — {t.products(origin.products)}</b>
            <div className="text-slate-600 mt-0.5">{t.fromOcrWhy}</div>
          </div>
          {onBackToOcr && <button onClick={onBackToOcr} disabled={busy} className="text-indigo-700 font-semibold underline disabled:opacity-50" data-testid="back-to-ocr">↩ {t.backToOcr}</button>}
        </div>
      )}
      {/* Phases */}
      <div className="grid grid-cols-2 md:grid-cols-5 gap-2" data-testid="phase-stepper">
        {t.phases.map(([title, sub], i) => {
          const n = i + 1;
          // Phases 4 and 5 wait until every code decision in phase 3 is made.
          const reachable = !busy && (n === 1 || n === 2 || (!branchIssues && (n === 3 || (n === 4 && !pending3) || (n === 5 && outputs !== null && !pending3))));
          const on = n === phase;
          const done = (n === 1 && !!conn) || (n > 1 && n < phase);
          return (
            <button key={n} disabled={!reachable} onClick={() => { if (reachable) { setReviewTab('a'); setPhase(n as 1 | 2 | 3 | 4 | 5); } }} data-testid={`phase-${n}`}
              className={`text-start rounded-xl border px-3 py-2 ${on ? 'border-indigo-500 ring-2 ring-indigo-100 bg-white' : reachable || done ? 'border-slate-200 bg-white hover:bg-slate-50' : 'border-slate-100 bg-slate-50 text-slate-400'}`}>
              <div className="text-sm font-bold">{done && !on ? <span className="text-emerald-600">✓ </span> : null}{n}. {title}</div>
              <div className="text-xs text-slate-500">{n === 1 ? (conn ? t.branchesN(setup?.codes.length ?? 1) : t.noAccount) : (n === 4 || n === 5) && pending3 ? `🔒 ${t.pendingShort(pending3)}` : n > 2 && branchIssues ? `🔒 ${t.branchPending}` : sub}</div>
            </button>
          );
        })}
      </div>

      {phase === 3 && current && (
        <ReviewStep
          key={activeSheet}
          fileName={fileData.name}
          headers={product!.headers}
          rows={product!.rows}
          sourceRows={product!.sourceRows}
          skippedRows={product!.skippedRows.map((r) => r + 1)}
          fields={fieldIndex}
          variableRows={variableRows}
          knownSkus={siblingSkus}
          review={reviews[activeSheet] ?? EMPTY_REVIEW}
          onReview={(next) => { setReviews((prev) => ({ ...prev, [activeSheet]: next })); setOutputs(null); }}
          tax={tax}
          onTax={(next) => {
            // A different tax decision (VAT ↔ ask ↔ OOS): the "out of scope" question is asked again.
            setTax(next.decision?.kind !== tax.decision?.kind ? { ...next, explicitOos: undefined } : next);
            setOutputs(null);
          }}
          vatSources={vatSources}
          lang={lang}
          addLog={log}
          onBack={() => { setPhase(2); setStep('c'); }}
          onMapping={() => { setPhase(2); setStep('b'); }}
          onNext={() => setPhase(4)}
          onRun={(run) => setRuns((prev) => ({ ...prev, [activeSheet]: run }))}
          initialTab={reviewTab}
          sheetPicker={<SheetPicker />}
          client={account?.client}
          onTaxSeen={onTaxSeen}
        />
      )}

      {(phase === 4 || phase === 5) && current && classification && (
        <div hidden={phase !== 4}>
        <OutputStep
          key={activeSheet}
          fileName={fileData.name}
          headers={product!.headers}
          rows={product!.rows}
          sourceRows={product!.sourceRows}
          skippedRows={product!.skippedRows.map((r) => r + 1)}
          fields={fieldIndex}
          groups={classification.applied.groups}
          run={runs[activeSheet] ?? null}
          variableRows={variableRows}
          review={reviews[activeSheet] ?? EMPTY_REVIEW}
          tax={tax}
          vatSources={vatSources}
          branches={branches}
          branchCols={outBranchCols}
          samePrices={setup?.samePrices ?? true}
          siblings={siblings}
          knownSkus={siblingSkus}
          lang={lang}
          addLog={log}
          onBack={() => { setReviewTab('a'); setPhase(3); }}
          onFixTax={() => { setReviewTab('c'); setPhase(3); }}
          onBuilt={setOutputs}
          onNext={() => setPhase(5)}
          sheetPicker={<SheetPicker />}
        />
        </div>
      )}

      {phase === 1 && (
        <AccountStep lang={lang} addLog={log} conn={conn} onConn={onConn} setup={setup} onSetup={setSetup} hasFile onNext={() => { setPhase(2); setStep('b'); }} />
      )}

      {/* Kept mounted once opened: the connection survives a trip back to phase 3 / 4. */}
      {(phase === 5 || seen5) && (
        <div hidden={phase !== 5}>
        <UploadStep
          lang={lang}
          addLog={log}
          outputs={outputs}
          onAccount={setAccount}
          conn={conn}
          locations={setup && setup.codes.length > 1 ? { count: setup.codes.length, samePrices: setup.samePrices } : undefined}
          onResult={onUploaded}
          onBusy={setBusy}
          onBack={() => setPhase(4)}
          onFixTax={() => { setReviewTab('c'); setPhase(3); }}
          fromOcr={origin?.kind === 'ocr'}
        />
        </div>
      )}

      {phase === 2 && <>
      {/* Tabs */}
      <div className="flex gap-2 flex-wrap">
        {(['a', 'b', 'c'] as const).map((k) => (
          <button key={k} onClick={() => setStep(k)} data-testid={`step-${k}`}
            className={`px-4 py-2 rounded-lg text-sm font-semibold border ${step === k ? 'bg-indigo-600 text-white border-indigo-600' : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'}`}>
            {k === 'a' ? t.tabA : k === 'b' ? t.tabB : t.tabC}
          </button>
        ))}
      </div>

      {/* ===== A: sheets & source ===== */}
      {step === 'a' && (
        <div className="space-y-4">
          <div className="bg-blue-50 border border-blue-100 rounded-lg p-3 text-sm text-blue-900">
            📄 <b>{fileData.name}</b> — {t.sheets(sheets.length, included.length)}
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {sheets.map((s, i) => (
              <div key={s.name} data-testid={`sheet-card-${i}`}
                className={`bg-white rounded-xl border p-4 ${s.included ? 'border-indigo-400 ring-2 ring-indigo-100' : 'border-slate-200 opacity-60'}`}>
                <div className="flex justify-between items-center">
                  <b className="truncate" title={s.name}>{s.name}</b>
                  <input type="checkbox" aria-label={s.name} checked={s.included} onChange={(e) => updateSheet(i, { included: e.target.checked })} />
                </div>
                <div className="my-2">
                  <span className={`text-xs font-semibold px-2 py-0.5 rounded-full ${s.source.source === 'not-products' ? 'bg-slate-100 text-slate-600' : 'bg-indigo-50 text-indigo-700'}`} data-testid={`sheet-source-${i}`}>
                    {s.source.source === 'not-products' ? `${t.notProducts} — ${s.source.why}` : s.source.why}
                  </span>
                </div>
                <table className="w-full text-sm">
                  <tbody>
                    <tr><td className="text-slate-500 py-0.5">{t.headerRow}</td><td>{t.row} {s.headerRow + s.firstRow + 1}</td></tr>
                    <tr><td className="text-slate-500 py-0.5">{t.rows}</td><td data-testid={`sheet-rows-${i}`}>{sheetCounts[i]
                      ? <>{t.products(sheetCounts[i]!.rows.length)}{sheetCounts[i]!.skipped > 0 && <span className="text-amber-700"> · {t.skippedShort(sheetCounts[i]!.skipped)}</span>}</>
                      : s.rows.length.toLocaleString('en')}</td></tr>
                    <tr><td className="text-slate-500 py-0.5">{t.confidence}</td><td>{pct(s.source.confidence)}</td></tr>
                  </tbody>
                </table>
              </div>
            ))}
          </div>
          <div className="flex justify-end">
            <button onClick={() => setStep('b')} disabled={included.length === 0} className="bg-indigo-600 disabled:bg-slate-300 text-white font-semibold px-5 py-2 rounded-lg flex items-center gap-2">
              {t.next} <Arrow size={16} />
            </button>
          </div>
        </div>
      )}

      {/* ===== B: column mapping ===== */}
      {step === 'b' && current && (() => {
        const withData = current.mapping.filter((m) => m.profile.filled > 0);
        const mapped = current.mapping.filter((m) => m.field);
        const high = mapped.filter((m) => m.confidence >= HIGH_CONFIDENCE).length;
        const review = mapped.length - high;
        const ignored = withData.length - mapped.length;
        const fi = toFieldIndex(current.mapping);
        const isSaved = current.mapping.some((m) => m.reasons.includes('saved'));
        const open = unassigned(fi, current.colBranch, setup);
        const twice = doubled(fi, current.colBranch, setup);
        const label = (c: number) => current.mapping[c]?.header || `(${c + 1})`;
        return (
          <div className="space-y-4">
            {isMultiBranch(setup) && open.length > 0 && (
              <div className="bg-amber-50 border border-amber-300 rounded-xl p-3 text-sm" data-testid="branch-ask" role="alert">
                <b className="text-amber-800">⚠ {t.whichBranch(label(open[0]))}</b> <span className="text-slate-600">— {t.whichBranchWhy}</span>
                <div className="flex gap-2 flex-wrap mt-2">
                  {setup.codes.map((c, b) => (
                    <button key={c} onClick={() => setColBranch(open[0], b)} data-testid={`branch-pick-${b}`}
                      className="border border-slate-200 bg-white rounded-lg px-3 py-1.5 hover:border-indigo-400">{conn?.branchNames[conn.branches.indexOf(c)] ?? c}</button>
                  ))}
                </div>
              </div>
            )}
            {isMultiBranch(setup) && twice.length > 0 && (
              <div className="bg-red-50 border border-red-200 rounded-xl p-3 text-sm text-red-800" data-testid="branch-twice" role="alert">⚠ {t.branchTwice(label(twice[0]))}</div>
            )}
            <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
              <Kpi n={`${mapped.length} / ${withData.length}`} l={t.mapped} />
              <Kpi n={high} l={t.high} tone="text-emerald-700" />
              <Kpi n={review} l={t.review} tone="text-amber-700" />
              <Kpi n={ignored} l={t.ignored} tone="text-slate-500" />
            </div>
            <div className="bg-white rounded-xl border border-slate-200 p-4">
              <div className="flex justify-between items-center flex-wrap gap-2 mb-3">
                <SheetPicker />
                {isSaved && <span className="text-xs font-semibold px-2 py-0.5 rounded-full bg-violet-50 text-violet-700">✓ {t.savedBadge}</span>}
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-sm" data-testid="mapping-table">
                  <thead>
                    <tr className="text-slate-500 bg-slate-50">
                      <th className="text-start p-2">{t.column}</th><th className="text-start p-2">{t.samples}</th>
                      <th className="text-start p-2">{t.field}</th>{isMultiBranch(setup) && <th className="text-start p-2">{t.branch}</th>}<th className="text-start p-2">{t.confidence}</th><th className="text-start p-2">{t.why}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {current.mapping.map((m) => (
                      <tr key={m.index} className={`border-t border-slate-100 ${m.field ? '' : 'bg-amber-50/40'}`} data-testid={`map-row-${m.index}`}>
                        <td className="p-2 font-semibold whitespace-pre-line max-w-[200px]">{m.header || <i className="text-slate-400">({m.index + 1})</i>}</td>
                        <td className="p-2 text-xs text-slate-500 max-w-[220px] truncate" title={m.profile.samples.join(' · ')}>{m.profile.samples.join(' · ') || '—'}</td>
                        <td className="p-2">
                          <select aria-label={`${t.field}: ${m.header || m.index + 1}`} className="border border-slate-200 rounded-md px-2 py-1 max-w-[220px]" value={m.field ?? ''} data-testid={`map-select-${m.index}`}
                            onChange={(e) => {
                              const field = (e.target.value || null) as TargetField | null;
                              // Phase 7: the tool remembers this column name for the next files.
                              changeMapping(setColumnField(current.mapping, m.index, field, multiFields), () => { if (m.header) updateLearning((st) => recordAlias(st, m.header, field)); });
                            }}>
                            <option value="">{t.ignore}</option>
                            {[...new Set([...(m.field ? [m.field] : []), ...PICKABLE_FIELDS])].map((f) => <option key={f} value={f}>{fieldLabel(f, lang)}</option>)}
                          </select>
                        </td>
                        {isMultiBranch(setup) && (
                          <td className="p-2">
                            {m.field && multiFields.has(m.field) ? (
                              <select aria-label={`${t.branch}: ${m.header || m.index + 1}`} data-testid={`map-branch-${m.index}`}
                                className={`border rounded-md px-2 py-1 max-w-[180px] ${current.colBranch[m.index] === undefined ? 'border-amber-400 bg-amber-50 text-amber-800 font-semibold' : 'border-emerald-200 bg-emerald-50'}`}
                                value={current.colBranch[m.index] ?? ''} onChange={(e) => setColBranch(m.index, e.target.value === '' ? null : Number(e.target.value))}>
                                <option value="">{t.pickBranch}</option>
                                {setup.codes.map((c, b) => <option key={c} value={b}>{conn?.branchNames[conn.branches.indexOf(c)] ?? c}</option>)}
                              </select>
                            ) : m.field === 'cost' || (m.field === 'retail_price' && setup.samePrices) ? <span className="text-[11px] px-1.5 py-0.5 rounded bg-blue-50 text-blue-700">{m.field === 'cost' ? t.allBranchesOne : t.allBranches(setup.codes.length)}</span> : <span className="text-slate-300">—</span>}
                          </td>
                        )}
                        <td className="p-2">
                          {m.field ? (
                            <div className="flex items-center gap-2 text-xs font-bold">
                              <div className="w-14 h-1.5 bg-slate-100 rounded overflow-hidden">
                                <div className={`h-full ${m.confidence >= HIGH_CONFIDENCE ? 'bg-emerald-500' : 'bg-amber-500'}`} style={{ width: pct(m.confidence) }} />
                              </div>
                              {pct(m.confidence)}
                            </div>
                          ) : <span className="text-slate-400">—</span>}
                        </td>
                        <td className="p-2">
                          <div className="flex gap-1 flex-wrap">
                            {m.reasons.map((r) => <span key={r} className={`text-[11px] px-1.5 py-0.5 rounded ${REASON_TEXT[r].tone}`}>{REASON_TEXT[r][lang]}</span>)}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="bg-white rounded-xl border border-slate-200 p-4">
                <h3 className="font-semibold mb-2">{t.required}</h3>
                <div className="flex gap-2 flex-wrap" data-testid="required-fields">
                  {REQUIRED.map((f) => {
                    const col = fi[f]?.[0];
                    const missing = col === undefined ? -1 : (product?.rows ?? []).filter((r) => String(r[col] ?? '').trim() === '').length;
                    const ok = missing === 0;
                    // A missing SKU is generated — expected, so information, not a warning.
                    const gen = f === 'sku' && !ok;
                    return (
                      <span key={f} data-testid={`required-${f}`} className={`text-xs font-semibold px-2 py-1 rounded-full ${ok ? 'bg-emerald-50 text-emerald-700' : gen ? 'bg-blue-50 text-blue-700' : 'bg-amber-50 text-amber-800'}`}>
                        {ok ? '✓' : gen ? 'ℹ' : '⚠'} {fieldLabel(f, lang)}{gen ? ` — ${missing === -1 ? t.skuGenerated : t.skuEmpty(missing)}` : missing === -1 ? ` — ${t.notMapped}` : missing > 0 ? ` — ${t.missing(missing)}` : ''}
                      </span>
                    );
                  })}
                </div>
                {!!product?.skipped && <p className="text-xs text-slate-500 mt-2" data-testid="skipped-rows">{t.skipped(product.skipped)}</p>}
              </div>
              <div className="bg-white rounded-xl border border-slate-200 p-4 flex items-center gap-2 flex-wrap">
                <button className="border border-slate-200 rounded-md px-3 py-1.5 text-sm font-semibold flex items-center gap-1 hover:bg-slate-50" data-testid="save-mapping"
                  onClick={() => { saveProfile(STORE, current.mapping); addLog(t.saved, 'success'); }}>
                  <Save size={14} /> {t.save}
                </button>
                <button className="border border-slate-200 rounded-md px-3 py-1.5 text-sm font-semibold flex items-center gap-1 hover:bg-slate-50"
                  onClick={() => changeMapping(current.autoMapping)}>
                  <RotateCcw size={14} /> {t.reset}
                </button>
              </div>
            </div>
            <div className="flex justify-between">
              <button onClick={() => setStep('a')} className="border border-slate-200 bg-white px-4 py-2 rounded-lg flex items-center gap-2"><BackArrow size={16} /> {t.back}</button>
              <button onClick={() => setStep('c')} className="bg-indigo-600 text-white font-semibold px-5 py-2 rounded-lg flex items-center gap-2">{t.next} <Arrow size={16} /></button>
            </div>
          </div>
        );
      })()}

      {/* ===== C: product grouping ===== */}
      {step === 'c' && current && classification && (() => {
        const { base, applied } = classification;
        const c = applied.counts;
        const rowName = (r: number) => {
          const idx = current.mapping.find((m) => m.field === 'name')?.index;
          return idx === undefined ? `#${r + 1}` : String(product?.rows[r]?.[idx] ?? '');
        };
        // With "all simple" on, every uncertain group (variable or simple) is settled as simple.
        const uncertain = allSimple ? [] : base.groups.map((g, i) => ({ g, i })).filter((x) => x.g.uncertain);
        // Every variable group the tool found, with its index and what it became. An uncertain
        // group answered "simple" in its own box above is not listed twice.
        const splitFrom = new Map<number, string[]>();
        for (const g of applied.groups) if (g.from !== undefined) splitFrom.set(g.from, [...(splitFrom.get(g.from) ?? []), g.name]);
        const found = base.groups.map((g, i) => ({ g, i })).filter((x) => x.g.kind === 'variable' && (allSimple || !x.g.uncertain || !splitFrom.has(x.i)));
        const madeSimple = found.filter((x) => splitFrom.has(x.i));
        const setKind = (i: number, k: GroupKind) => { setDecisions((prev) => new Map(prev).set(`${activeSheet}:${i}`, k)); setOutputs(null); };
        const packs = applied.groups.filter((g) => g.kind === 'packs');
        const composite = applied.groups.filter((g) => g.kind === 'composite');
        return (
          <div className="space-y-4">
            <div className="flex justify-end"><SheetPicker /></div>
            <button type="button" role="switch" aria-checked={allSimple} data-testid="all-simple"
              onClick={() => { setAllSimple((v) => !v); setOutputs(null); }}
              className={`w-full text-start flex gap-3 items-start rounded-xl border p-4 ${allSimple ? 'bg-blue-50 border-blue-200' : 'bg-white border-slate-200'}`}>
              <span className={`relative flex-none mt-0.5 w-10 h-[22px] rounded-full transition-colors ${allSimple ? 'bg-indigo-600' : 'bg-slate-300'}`}>
                <span className={`absolute top-[3px] w-4 h-4 rounded-full bg-white transition-all ${allSimple ? 'start-[21px]' : 'start-[3px]'}`} />
              </span>
              <span>
                <b>{t.allSimple}</b>
                <span className="block text-sm text-slate-500 mt-0.5">{allSimple ? t.allSimpleOn : t.allSimpleOff}</span>
              </span>
            </button>

            <div className="grid grid-cols-2 md:grid-cols-5 gap-3" data-testid="group-counts">
              <Kpi n={c.simple} l={t.simple} />
              <Kpi n={<>{c.variable} <span className="text-sm text-slate-500">→ {c.variants} {t.variants}</span></>} l={t.variable} />
              <Kpi n={c.packs} l={t.packs} />
              <Kpi n={c.composite} l={t.composite} />
              <Kpi n={uncertain.filter((x) => !decisions.has(`${activeSheet}:${x.i}`)).length} l={t.uncertain} tone="text-amber-700" />
            </div>

            {uncertain.length > 0 && (
              <Section title={t.uncertain} hint={t.decide}>
                {uncertain.map(({ g, i }) => {
                  const key = `${activeSheet}:${i}`;
                  return (
                    <div key={key} className="border border-amber-200 bg-amber-50 rounded-lg p-3 flex justify-between items-center flex-wrap gap-2 mb-2" data-testid="uncertain-group">
                      <b>{g.rows.map(rowName).join(' · ')}</b>
                      <div className="flex items-center gap-2 text-sm">
                        <span className="text-slate-600">{g.uncertain!.reason}</span>
                        <select aria-label={t.decide} className="border border-slate-200 rounded-md px-2 py-1 bg-white" value={decisions.get(key) ?? g.uncertain!.choices[0]}
                          onChange={(e) => { setDecisions((prev) => new Map(prev).set(key, e.target.value as GroupKind)); setOutputs(null); }}>
                          {g.uncertain!.choices.map((k) => <option key={k} value={k}>{t.kinds[k]}</option>)}
                        </select>
                      </div>
                    </div>
                  );
                })}
              </Section>
            )}

            {allSimple && madeSimple.length > 0 && (
              <>
                <div className="bg-amber-50 border border-amber-200 rounded-lg p-3 text-sm text-amber-900" data-testid="all-simple-note">
                  {t.allSimpleNote(madeSimple.length, madeSimple.reduce((n, x) => n + x.g.rows.length, 0))}
                </div>
                <Section title={t.wasVariable}>
                  {madeSimple.slice(0, LIST_LIMIT).map(({ g, i }) => (
                    <div key={i} className="border border-slate-200 rounded-lg mb-2 overflow-hidden" data-testid="made-simple-group">
                      <div className="flex justify-between items-center bg-emerald-50 px-3 py-2 border-b border-slate-200">
                        <b>{g.name}</b>
                        <span className="text-xs font-semibold px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-700">{t.nSimple(splitFrom.get(i)!.length)}</span>
                      </div>
                      <div className="px-3 py-2 text-sm text-slate-600 flex flex-wrap gap-x-4 gap-y-1">
                        {splitFrom.get(i)!.map((n, k) => <span key={k}>{n}</span>)}
                      </div>
                    </div>
                  ))}
                  {madeSimple.length > LIST_LIMIT && <div className="text-sm text-slate-500">{t.more(madeSimple.length - LIST_LIMIT)}</div>}
                </Section>
              </>
            )}

            {!allSimple && found.length > 0 && (
              <Section title={t.variableGroups}>
                {found.slice(0, LIST_LIMIT).map(({ g, i }) => {
                  const split = splitFrom.get(i);
                  return (
                    <div key={i} className="border border-slate-200 rounded-lg mb-2 overflow-hidden" data-testid="variable-group">
                      <div className={`flex justify-between items-center gap-2 px-3 py-2 border-b border-slate-200 ${split ? 'bg-emerald-50' : 'bg-slate-50'}`}>
                        <span className="flex items-center gap-2">
                          <b>{g.name}</b>
                          {split
                            ? <span className="text-xs font-semibold px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-700">{t.nSimple(split.length)} — {t.yourChoice}</span>
                            : <span className="text-xs font-semibold px-2 py-0.5 rounded-full bg-indigo-50 text-indigo-700">{(g.options ?? []).join(' · ')}</span>}
                        </span>
                        <span className="inline-flex border border-slate-200 rounded-md overflow-hidden text-xs" role="group" aria-label={g.name}>
                          <button type="button" aria-pressed={!split} data-testid={`keep-variable-${i}`} onClick={() => setKind(i, 'variable')}
                            className={`px-2.5 py-1 ${!split ? 'bg-indigo-600 text-white font-bold' : 'bg-white'}`}>{t.asVariable}</button>
                          <button type="button" aria-pressed={!!split} data-testid={`make-simple-${i}`} onClick={() => setKind(i, 'simple')}
                            className={`px-2.5 py-1 ${split ? 'bg-emerald-700 text-white font-bold' : 'bg-white'}`}>{t.asSimple}</button>
                        </span>
                      </div>
                      <div className="px-3 py-2 text-sm text-slate-600 flex flex-wrap gap-x-4 gap-y-1">
                        {split
                          ? split.map((n, k) => <span key={k}>{n}</span>)
                          : g.rows.map((r, k) => <span key={r}>{(g.values?.[k] ?? []).filter(Boolean).join(' / ') || rowName(r)}</span>)}
                      </div>
                    </div>
                  );
                })}
                {found.length > LIST_LIMIT && <div className="text-sm text-slate-500">{t.more(found.length - LIST_LIMIT)}</div>}
              </Section>
            )}

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {packs.length > 0 && (
                <Section title={t.packsList}>
                  <ul className="text-sm space-y-1">{packs.slice(0, LIST_LIMIT).map((g, k) => <li key={k}>{g.name}</li>)}</ul>
                  {packs.length > LIST_LIMIT && <div className="text-sm text-slate-500 mt-1">{t.more(packs.length - LIST_LIMIT)}</div>}
                </Section>
              )}
              {composite.length > 0 && (
                <Section title={t.compositeList}>
                  <ul className="text-sm space-y-1">{composite.slice(0, LIST_LIMIT).map((g, k) => <li key={k}>{g.name}</li>)}</ul>
                  {composite.length > LIST_LIMIT && <div className="text-sm text-slate-500 mt-1">{t.more(composite.length - LIST_LIMIT)}</div>}
                </Section>
              )}
              <Section title={t.how}>
                <ul className="text-sm text-slate-600 list-disc ps-5 space-y-1">{t.howList.map((x) => <li key={x}>{x}</li>)}</ul>
              </Section>
            </div>

            <div className="flex justify-between">
              <button onClick={() => setStep('b')} className="border border-slate-200 bg-white px-4 py-2 rounded-lg flex items-center gap-2"><BackArrow size={16} /> {t.back}</button>
              <button onClick={() => setPhase(3)} disabled={branchIssues > 0} title={branchIssues ? t.branchPending : undefined} className="bg-indigo-600 disabled:opacity-50 text-white font-semibold px-5 py-2 rounded-lg flex items-center gap-2" data-testid="to-phase-3">
                <ShieldCheck size={16} /> {t.nextPhase} <Arrow size={16} />
              </button>
            </div>
          </div>
        );
      })()}
      </>}
    </div>
  );
};

const Kpi: React.FC<{ n: React.ReactNode; l: string; tone?: string }> = ({ n, l, tone = 'text-slate-900' }) => (
  <div className="bg-white rounded-xl border border-slate-200 p-3">
    <div className={`text-2xl font-bold ${tone}`}>{n}</div>
    <div className="text-xs text-slate-500">{l}</div>
  </div>
);

const Section: React.FC<{ title: string; hint?: string; children: React.ReactNode }> = ({ title, hint, children }) => (
  <div className="bg-white rounded-xl border border-slate-200 p-4">
    <div className="flex justify-between items-center mb-3">
      <h3 className="font-semibold flex items-center gap-2">
        {hint ? <AlertTriangle size={16} className="text-amber-600" /> : <CheckCircle2 size={16} className="text-emerald-600" />} {title}
      </h3>
      {hint && <span className="text-sm text-slate-500">{hint}</span>}
    </div>
    {children}
  </div>
);

export default AutoImportTab;
