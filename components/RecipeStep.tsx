/**
 * Phase 6 — manufactured products (a menu with recipes). Replaces the separate
 * "rewaa-menu-upload" tool.
 *
 *   A. Understand & check — the layout found, the recipe checks (with fixes),
 *      the products with their ingredients, cost and margin.
 *   B. Plan — connect (as phase 5), then: new raw materials, new categories,
 *      new products, existing SKUs (same recipe → price + tax updated; other
 *      recipe → left, reported), raw materials with another cost (left,
 *      reported), tax, dry run, first-N test.
 *   C. Upload & match — progress, rejected rows, the match report (Excel), the
 *      Zoho note.
 *
 * Creating products needs the extension (the platform login); the checks work
 * anywhere.
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, CheckCircle2, Circle, Download, Loader2, RefreshCw, XCircle, AlertTriangle, Pause } from 'lucide-react';
import type { LogEntry } from '../types';
import {
  applyFixes, checkRecipes, planRecipes, recipeNote, recipeReport, resultCounts, generatedSkus, skuKey, BLOCKING, NO_FIXES,
  type RecipeFile, type RecipeFixes, type IssueCode, type AccountVariant, type Category, type RecipeRow,
} from '../utils/core/recipes';
import { arStamp } from '../utils/core/upload';
import { isValidVatNumber } from '../utils/core/tax';
import { isExtension, zohoTaskTabs, setPlatformClientId, type ZohoTaskTab } from '../services/rewaa/chromeBridge';
import { connectAccount, NeedClientId, type Conn, type ConnStep, type Dot } from '../services/rewaa/connect';
import { groupRejections, recordUpload, clientKey } from '../utils/core/learning';
import { updateLearning } from '../services/learningStore';
import { Platform, TAX_OOS, TAX_S, type TaxCode } from '../services/rewaa/platform';
import { runRecipes, type RecipeEvent, type RecipeRunOutput, type RecipeStep as RStep } from '../services/rewaa/runRecipes';
import type { StepState } from '../services/rewaa/runUpload';
import { sheetsWorkbook } from '../services/outputWorkbook';
import { downloadBytes, XLSX_MIME } from '../services/download';
import { bytesToBase64 } from '../utils/zohoBridge';
import { arMade } from '../utils/core/plural';
import { expandRowProps } from './expandRow';

interface Props {
  lang: 'ar' | 'en';
  addLog: (msg: string, type?: LogEntry['type']) => void;
  fileName: string;
  file: RecipeFile;
  onBusy: (busy: boolean) => void;
  /** Treat the file as an ordinary product file instead. */
  onExit: () => void;
}

const T = {
  ar: {
    title: 'المنتجات المصنّعة (منيو بالوصفات)', exit: 'عامله كملف منتجات عادي',
    tabA: 'أ. فهم وفحص الوصفات', tabB: 'ب. خطة الرفع', tabC: 'ج. الرفع والمطابقة',
    found: 'الملف فيه وصفات', auto: '✓ تعرّفنا عليه تلقائياً', layout: 'الشكل',
    wide: (p: string, r: string | null) => `عريض — ورقة «${p}»${r ? ` + ورقة «${r}»` : ' (بدون ورقة مواد خام)'}`,
    bom: (p: string) => `طويل (سطر لكل مكوّن) — ورقة «${p}»`,
    summary: 'الملخص', kpi: ['منتج مصنّع', 'مادة خام', 'سطر مكوّن', 'فئة', 'أخطاء تمنع الرفع', 'تنبيهات'],
    checks: 'فحص الوصفات', allOk: 'الرموز فريدة، وكل مكوّن له كمية.',
    issue: {
      'no-sku': 'منتجات بدون رمز (SKU)', 'dup-sku': 'رمز منتج مكرر', 'no-name': 'منتج بدون اسم', 'bad-price': 'سعر بيع ناقص أو غلط',
      'no-ing': 'منتج بدون مكونات', 'no-qty': 'مكوّن بدون كمية', 'dup-ing': 'مكوّن مكرر في نفس المنتج', 'sku-is-raw': 'رمز المنتج نفس رمز مادة خام',
      'raw-missing': 'مادة خام مو موجودة لا في ورقة المواد الخام ولا في الحساب', 'no-category': 'منتج بدون فئة', 'negative-margin': 'التكلفة أعلى من سعر البيع',
      'raw-not-in-sheet': 'مادة خام مو في ورقة المواد الخام — نتأكد منها في الحساب بعد الربط', 'raw-dup': 'مادة خام مكررة في ورقتها', 'raw-no-cost': 'مادة خام بدون تكلفة',
    } as Record<IssueCode, string>,
    fixQty: 'اكتب الكمية', merge: 'ادمج الكميات', genSku: 'ولّد رموز (MFG-0001 …)', fixed: 'تصلّح',
    products: 'المنتجات', search: 'بحث بالاسم أو الرمز', fAll: 'الكل', fIssue: 'فيها ملاحظات', fNeg: 'هامش سالب',
    cols: ['الرمز', 'المنتج', 'الفئة', 'سعر البيع', 'المكونات', 'التكلفة المتوقعة', 'الهامش', 'الحالة'], ready: 'جاهز', moreRows: (n: number) => `… و ${n} غيرها`,
    clickRow: 'اضغط أي منتج يفتح مكوناته. التكلفة = مجموع (تكلفة المادة × الكمية) من ورقة المواد الخام، أو من الحساب بعد الربط.',
    next: 'التالي', back: 'رجوع',
    extOnly: 'إنشاء المنتجات يشتغل من إضافة Chrome (Rewaa Helper) بس — هنا تقدر تفحص الملف.',
    zohoTask: 'التاسك في Zoho', refresh: 'تحديث', noTasks: 'ما لقيت تاسك مفتوح في Zoho — افتح صفحة التاسك ثم اضغط تحديث.', connect: 'اربط بالحساب', reconnect: 'أعد الربط',
    steps: { task: 'قراءة التاسك', link: 'الرابط الخلفي', login: 'تسجيل الدخول', settings: 'قراءة الإعدادات', products: 'قراءة المنتجات الموجودة' } as Record<ConnStep, string>,
    clientId: 'معرّف تسجيل الدخول للمنصة (Client ID)', save: 'حفظ',
    linkHelp: 'ما فيه رابط صالح. اضغط "Backdoor" في التاسك، أو افتح admin.platform.rewaatech.com وسجّل دخول، ثم أعد الربط.',
    linkHelpDry: 'في التجربة ما نطلب رابط جديد من الأدمن. اضغط "Backdoor" في التاسك ثم أعد الربط.',
    linkProblem: { 'other-email': 'الرابط اللي في الملاحظات لحساب ثاني.', expired: 'الرابط منتهي أو باقي عليه أقل من 30 دقيقة.', 'capital-email': 'إيميل الرابط فيه حروف كبيرة.', none: '' },
    order: 'ترتيب الرفع',
    oRaws: (n: number, all: number) => `المواد الخام الجديدة: ${n} من ${all}`, oRawsWhy: 'الموجودة في الحساب بنفس الرمز ما تنضاف. الجديدة تنضاف كمنتجات قابلة للشراء بتكلفتها.',
    oCats: (n: number) => `الفئات الجديدة: ${n}`, oCreate: (n: number) => `المنتجات المصنّعة: ${n} جديد`, oCreateWhy: 'كل منتج «مصنّع» بمكوناته وكمياته وسعره وفئته وضريبته — طلب مباشر لكل منتج.',
    oVerify: 'المطابقة', oVerifyWhy: 'تقرأ كل منتج ووصفته من المنصة وتقارنها بالملف ← تقرير إكسل.',
    existing: (n: number) => `${arMade(n)} — الرمز موجود في الحساب`, existingRule: 'نقارن وصفته وقت الرفع: نفس المكونات بنفس المقادير ← نحدّث السعر والضريبة. مختلفة ← ما نلمسه، ويطلع في التقرير.',
    costDiff: (n: number) => `${n} مادة خام تكلفتها في الملف تختلف عن الحساب`, costRule: 'ما نغيّرها — تطلع في التقرير (تكلفة الملف / تكلفة الحساب).',
    missing: (n: number) => `${n} مادة خام مو موجودة لا في الملف ولا في الحساب — أضفها لورقة المواد الخام أو احذفها من الوصفات`,
    tax: 'الضريبة', taxVat: (v: string) => `S — الرقم الضريبي ${v}`, taxAsk: 'ما فيه رقم ضريبي — اسأل العميل واختر:', taxS: 'خاضع (S)', taxOos: 'غير خاضع (VATEX-SA-OOS)',
    dry: '🧪 تجربة فقط (ما يتغير شي)', firstN: 'ابدأ بأول', firstNEnd: 'منتج بس — وراجعها على المنصة', start: 'ابدأ', startDry: 'ابدأ التجربة',
    blocked: { checks: 'فيه أخطاء حمراء في الفحص', tax: 'اختر الضريبة', missing: 'مواد خام ناقصة', none: 'ما فيه شي ينرفع' },
    safe: 'إعادة التشغيل آمنة: بعد كل رفع تنقرأ المنتجات من جديد، واللي انحفظ ما يتكرر.',
    progress: 'التقدّم', stepN: { raws: 'المواد الخام', categories: 'الفئات', existing: 'المنتجات الموجودة', create: 'المنتجات المصنّعة', verify: 'المطابقة' } as Record<RStep, string>,
    stop: 'إيقاف', stopping: 'بيوقف بعد المنتج الحالي…',
    rowState: { created: 'تم', updated: 'تحدّث', diff: 'وصفة مختلفة – ما تغيّر', rejected: 'مرفوض', dry: '🧪 كان بينضاف', pending: '…' } as Record<RecipeRow['state'], string>,
    leftTitle: 'مرفوض أو ما تغيّر', retry: 'أعد المحاولة', match: 'المطابقة مع المنصة',
    matchKpi: (a: number, b: number) => `${a}/${b} منتج مطابق`, lineKpi: (a: number, b: number) => `${a}/${b} سطر مكوّن`,
    report: 'تحميل التقرير (.xlsx)', allMatch: 'كل المنتجات مطابقة في الاسم والفئة والسعر والمكونات.',
    note: 'ملاحظة Zoho (نفس صيغة المرحلة 5)', flag: 'FLAG على التاسك', post: 'أضف الملاحظة للتاسك', posted: 'انضافت الملاحظة ✓', dryNoPost: 'تجربة — ما تنضاف ملاحظة.',
    done: (c: number, r: number) => `انتهى: ${c} انضاف، ${r} مرفوض.`,
  },
  en: {
    title: 'Manufactured products (menu with recipes)', exit: 'Treat as an ordinary product file',
    tabA: 'A. Understand & check', tabB: 'B. Upload plan', tabC: 'C. Upload & match',
    found: 'The file holds recipes', auto: '✓ recognised automatically', layout: 'Layout',
    wide: (p: string, r: string | null) => `Wide — sheet "${p}"${r ? ` + sheet "${r}"` : ' (no raw-material sheet)'}`,
    bom: (p: string) => `Long (one row per ingredient) — sheet "${p}"`,
    summary: 'Summary', kpi: ['manufactured products', 'raw materials', 'ingredient lines', 'categories', 'blocking errors', 'warnings'],
    checks: 'Recipe checks', allOk: 'SKUs are unique and every ingredient has a quantity.',
    issue: {
      'no-sku': 'Products without a SKU', 'dup-sku': 'Repeated product SKU', 'no-name': 'Product without a name', 'bad-price': 'Missing or invalid price',
      'no-ing': 'Product without ingredients', 'no-qty': 'Ingredient without a quantity', 'dup-ing': 'Ingredient repeated in one product', 'sku-is-raw': 'Product SKU equals a raw-material SKU',
      'raw-missing': 'Raw material neither in the raw sheet nor in the account', 'no-category': 'Product without a category', 'negative-margin': 'Cost above the sale price',
      'raw-not-in-sheet': 'Raw material not in the raw sheet — checked in the account after connecting', 'raw-dup': 'Raw material repeated in its sheet', 'raw-no-cost': 'Raw material without a cost',
    } as Record<IssueCode, string>,
    fixQty: 'Type the quantity', merge: 'Merge quantities', genSku: 'Generate SKUs (MFG-0001 …)', fixed: 'Fixed',
    products: 'Products', search: 'Search by name or SKU', fAll: 'All', fIssue: 'With notes', fNeg: 'Negative margin',
    cols: ['SKU', 'Product', 'Category', 'Price', 'Ingredients', 'Expected cost', 'Margin', 'Status'], ready: 'Ready', moreRows: (n: number) => `… and ${n} more`,
    clickRow: 'Click a product to see its ingredients. Cost = Σ (raw cost × quantity) from the raw sheet, or from the account after connecting.',
    next: 'Next', back: 'Back',
    extOnly: 'Creating products works from the Chrome extension (Rewaa Helper) only — here you can check the file.',
    zohoTask: 'Zoho task', refresh: 'Refresh', noTasks: 'No Zoho task open — open the task page, then refresh.', connect: 'Connect', reconnect: 'Reconnect',
    steps: { task: 'Read the task', link: 'Backdoor link', login: 'Log in', settings: 'Read settings', products: 'Read existing products' } as Record<ConnStep, string>,
    clientId: 'Platform login client ID', save: 'Save',
    linkHelp: 'No valid link. Press "Backdoor" on the task, or open admin.platform.rewaatech.com and log in, then connect again.',
    linkHelpDry: 'A dry run does not ask the admin site for a new link. Press "Backdoor" on the task, then connect again.',
    linkProblem: { 'other-email': 'The link in the notes is for another account.', expired: 'The link expired or has under 30 minutes left.', 'capital-email': 'The link email has capital letters.', none: '' },
    order: 'Upload order',
    oRaws: (n: number, all: number) => `New raw materials: ${n} of ${all}`, oRawsWhy: 'Those already in the account are not added. New ones are added as purchasable products with their cost.',
    oCats: (n: number) => `New categories: ${n}`, oCreate: (n: number) => `Manufactured products: ${n} new`, oCreateWhy: 'Each one "manufactured" with its ingredients, quantities, price, category and tax — one direct request each.',
    oVerify: 'Match', oVerifyWhy: 'Reads every product and recipe back and compares it with the file → Excel report.',
    existing: (n: number) => `${n} manufactured SKUs already in the account`, existingRule: 'Their recipe is compared during the run: same ingredients and quantities → price and tax updated; different → left as is and reported.',
    costDiff: (n: number) => `${n} raw materials have another cost in the file`, costRule: 'Not changed — listed in the report (file cost / account cost).',
    missing: (n: number) => `${n} raw materials are neither in the file nor in the account — add them to the raw sheet or remove them from the recipes`,
    tax: 'Tax', taxVat: (v: string) => `S — VAT number ${v}`, taxAsk: 'No VAT number — ask the client and choose:', taxS: 'Taxable (S)', taxOos: 'Not taxable (VATEX-SA-OOS)',
    dry: '🧪 Dry run (nothing changes)', firstN: 'Start with the first', firstNEnd: 'products only — then check them on the platform', start: 'Start', startDry: 'Start the dry run',
    blocked: { checks: 'Red errors in the checks', tax: 'Choose the tax', missing: 'Missing raw materials', none: 'Nothing to upload' },
    safe: 'Re-running is safe: products are read again after each upload, so saved ones are not repeated.',
    progress: 'Progress', stepN: { raws: 'Raw materials', categories: 'Categories', existing: 'Existing products', create: 'Manufactured products', verify: 'Match' } as Record<RStep, string>,
    stop: 'Stop', stopping: 'Stopping after the current product…',
    rowState: { created: 'Done', updated: 'Updated', diff: 'Other recipe – left', rejected: 'Rejected', dry: '🧪 would be added', pending: '…' } as Record<RecipeRow['state'], string>,
    leftTitle: 'Rejected or left as is', retry: 'Try again', match: 'Match with the platform',
    matchKpi: (a: number, b: number) => `${a}/${b} products match`, lineKpi: (a: number, b: number) => `${a}/${b} ingredient lines`,
    report: 'Download the report (.xlsx)', allMatch: 'Every product matches in name, category, price and ingredients.',
    note: 'Zoho note (phase 5 format)', flag: 'FLAG the task', post: 'Add the note to the task', posted: 'Note added ✓', dryNoPost: 'Dry run — no note is added.',
    done: (c: number, r: number) => `Done: ${c} added, ${r} rejected.`,
  },
};

const DOT: Record<Dot | StepState, React.ReactNode> = {
  wait: <Circle size={18} className="text-slate-300" />, skip: <Circle size={18} className="text-slate-300" />,
  run: <Loader2 size={18} className="text-indigo-600 animate-spin" />,
  done: <CheckCircle2 size={18} className="text-emerald-600" />,
  warn: <AlertTriangle size={18} className="text-amber-600" />,
  error: <XCircle size={18} className="text-red-600" />,
};
const card = 'bg-white rounded-xl border border-slate-200 p-4';
const pill = (tone: string) => `inline-block px-2 py-0.5 rounded-full text-xs font-semibold ${tone}`;
const money = (n: number | null | undefined, d = 2) => (n === null || n === undefined || Number.isNaN(n) ? '—' : n.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d }));
const SHOW = 200;
const STEPS: RStep[] = ['raws', 'categories', 'existing', 'create', 'verify'];

const RecipeStep: React.FC<Props> = (p) => {
  const t = T[p.lang];
  const ext = isExtension();
  const [tab, setTab] = useState<'a' | 'b' | 'c'>('a');
  const [fixes, setFixes] = useState<RecipeFixes>(NO_FIXES);
  const [q, setQ] = useState('');
  const [filter, setFilter] = useState<'all' | 'issue' | 'neg'>('all');
  const [open, setOpen] = useState<string | null>(null);
  // Connection.
  const [tasks, setTasks] = useState<ZohoTaskTab[]>([]);
  const [taskTab, setTaskTab] = useState<number | null>(null);
  const [dots, setDots] = useState<Record<ConnStep, Dot>>({ task: 'wait', link: 'wait', login: 'wait', settings: 'wait', products: 'wait' });
  const [connErr, setConnErr] = useState('');
  const [needClientId, setNeedClientId] = useState(false);
  const [clientId, setClientId] = useState('');
  const [conn, setConn] = useState<Conn | null>(null);
  const [cats, setCats] = useState<Category[]>([]);
  const [taxes, setTaxes] = useState<TaxCode[]>([]);
  // Plan and run.
  const [taxPick, setTaxPick] = useState<'S' | 'OOS' | null>(null);
  const [dry, setDry] = useState(true);
  const [useFirst, setUseFirst] = useState(true);
  const [firstN, setFirstN] = useState(2);
  const [busy, setBusy] = useState(false);
  const [events, setEvents] = useState<Partial<Record<RStep, RecipeEvent>>>({});
  const [out, setOut] = useState<RecipeRunOutput | null>(null);
  const [stopping, setStopping] = useState(false);
  const stopRef = useRef(false);
  const [flag, setFlag] = useState(false);
  const [noteText, setNoteText] = useState('');
  const [posted, setPosted] = useState(false);
  const [mention, setMention] = useState('');

  useEffect(() => { p.onBusy(busy); }, [busy]); // eslint-disable-line react-hooks/exhaustive-deps

  const fixed = useMemo(() => applyFixes(p.file, fixes), [p.file, fixes]);
  const account = useMemo<AccountVariant[]>(() => (conn?.variants ?? []).map((v) => ({
    id: v.id, productId: v.productId, sku: v.sku ?? '', name: v.productName ?? v.name ?? '', cost: v.cost === null || v.cost === undefined || v.cost === '' ? null : Number(v.cost), sourcing: v.sourcing,
  })), [conn]);
  const costs = useMemo(() => (conn ? new Map(account.map((a) => [a.sku, a.cost])) : undefined), [conn, account]);
  const check = useMemo(() => checkRecipes(fixed, costs), [fixed, costs]);
  const plan = useMemo(() => (conn ? planRecipes(fixed, account, cats) : null), [conn, fixed, account, cats]);
  const vat = conn ? (isValidVatNumber(conn.task.vat) ? conn.task.vat : isValidVatNumber(conn.platformVat) ? conn.platformVat : '') : '';
  const taxCode = vat ? TAX_S : taxPick === 'S' ? TAX_S : taxPick === 'OOS' ? TAX_OOS : null;
  const tax = taxCode ? Platform.pickTax(taxes, taxCode) : undefined;

  // ----- Connect -----
  const loadTasks = async () => {
    try {
      const list = await zohoTaskTabs();
      setTasks(list);
      if (list.length && (taskTab === null || !list.some((x) => x.tabId === taskTab))) setTaskTab(list[0].tabId);
    } catch (e) { p.addLog(`Zoho: ${(e as Error).message}`, 'error'); }
  };
  useEffect(() => { if (ext) void loadTasks(); }, [ext]); // eslint-disable-line react-hooks/exhaustive-deps

  /** Reads the account's products and categories again (after a run). */
  const refresh = async (c: Conn) => {
    const [variants, cs] = await Promise.all([c.platform.allVariants(), c.platform.categories().catch(() => [])]);
    setConn({ ...c, variants });
    setCats(cs);
  };

  const connect = async () => {
    const tabInfo = tasks.find((x) => x.tabId === taskTab);
    if (!tabInfo) return;
    setConnErr(''); setConn(null); setNeedClientId(false); setOut(null); setPosted(false); setEvents({});
    const d: Record<ConnStep, Dot> = { task: 'wait', link: 'wait', login: 'wait', settings: 'wait', products: 'wait' };
    setDots({ ...d });
    setBusy(true);
    try {
      const c = await connectAccount(tabInfo, {
        dry,
        text: { noEmail: p.lang === 'ar' ? 'التاسك ما فيه Super admin email' : 'The task has no Super admin email', noLink: (pr, isDry) => `${t.linkProblem[pr]} ${isDry ? t.linkHelpDry : t.linkHelp}`.trim() },
        onStep: (k, v) => { d[k] = v; setDots({ ...d }); },
      });
      const [cs, tx] = await Promise.all([c.platform.categories().catch(() => []), c.platform.taxes().catch(() => [])]);
      setConn(c); setCats(cs); setTaxes(tx);
      if (c.task.ownerId) void c.zoho.mention(c.task.ownerId, c.task.ownerName).then(setMention);
      p.addLog(`${c.task.name}: ${c.variants.length} products, ${cs.length} categories in the account`, 'info');
    } catch (e) {
      if (e instanceof NeedClientId) { setNeedClientId(true); setConnErr(t.clientId); return; }
      const msg = (e as Error).message;
      setConnErr(msg === 'email-mismatch' ? (p.lang === 'ar' ? 'إيميل الرابط غير إيميل التاسك — ما نكمل.' : 'The link email is not the task email — stopped.') : msg);
      p.addLog(`Connect: ${msg}`, 'error');
    } finally { setBusy(false); }
  };

  // ----- Run -----
  const blockers: (keyof typeof t.blocked)[] = [];
  if (check.blocked) blockers.push('checks');
  if (plan?.missing.length) blockers.push('missing');
  if (!tax) blockers.push('tax');
  if (plan && !plan.create.length && !plan.existing.length) blockers.push('none');

  const start = async () => {
    if (!conn || !plan || !tax || blockers.length) return;
    setBusy(true); setOut(null); setPosted(false); setEvents({}); stopRef.current = false; setStopping(false);
    setTab('c');
    try {
      const res = await runRecipes({
        platform: conn.platform, plan, categories: cats,
        variantIds: new Map(account.map((a) => [skuKey(a.sku), a.id])),
        taxId: tax.id, taxCode: String(tax.code ?? taxCode), locationIds: conn.locations.length ? conn.locations.map((l) => l.id) : [1],
        dry, limit: useFirst ? firstN : undefined,
        onEvent: (e) => setEvents((prev) => ({ ...prev, [e.step]: { ...prev[e.step], ...e } })),
        shouldStop: () => stopRef.current,
      });
      setOut(res);
      const c = resultCounts(res.result);
      setFlag(c.rejected + c.diff + res.result.costDiffs.length + res.result.rawsFailed.length > 0 || res.result.stopped || !!res.result.match?.bad);
      p.addLog(t.done(c.created + c.dry, c.rejected), c.rejected ? 'warning' : 'success');
      if (!dry) {
        // Phase 7: the platform's rejections go to "What the tool learned" like any upload's.
        const rejected = res.result.rows.filter((x) => x.state === 'rejected' && x.message).map((x) => ({ message: x.message!, sku: x.sku, name: x.name }));
        const sent = res.result.rows.filter((x) => x.state !== 'pending').length;
        updateLearning((st) => recordUpload(st, { rows: sent, groups: groupRejections(rejected, st, clientKey(conn.task.email)) }));
        await refresh(conn);
      }
    } catch (e) {
      p.addLog(`Recipes: ${(e as Error).message}`, 'error');
    } finally { setBusy(false); setStopping(false); }
  };

  const reportBytes = () => out ? sheetsWorkbook(recipeReport(out.result, conn?.task.accountName || p.fileName), p.lang === 'ar') : new Uint8Array();
  const reportName = () => `manufactured-report-${conn?.task.name || 'task'}-${new Date().toISOString().slice(0, 10)}.xlsx`;

  useEffect(() => {
    if (!out) return;
    setNoteText(recipeNote(out.result, arStamp(out.result.when), { flag, mention }));
  }, [out, flag, mention]);

  const post = async () => {
    if (!conn || !out || out.result.dry) return;
    setBusy(true);
    try {
      const id = await conn.zoho.addNote(conn.task.id, 'رفع المنتجات المصنّعة', noteText);
      await conn.zoho.attach(id, { name: reportName(), mime: XLSX_MIME, base64: bytesToBase64(reportBytes()) });
      setPosted(true);
      p.addLog(t.posted, 'success');
    } catch (e) {
      p.addLog(`Zoho: ${(e as Error).message}`, 'error');
    } finally { setBusy(false); }
  };

  // ----- View helpers -----
  const Arrow = p.lang === 'ar' ? ArrowLeft : ArrowRight;
  const BackArrow = p.lang === 'ar' ? ArrowRight : ArrowLeft;
  const byCode = useMemo(() => {
    const m = new Map<IssueCode, typeof check.issues>();
    for (const i of check.issues) m.set(i.code, [...(m.get(i.code) ?? []), i]);
    return m;
  }, [check]);
  const shown = check.products.filter((x) =>
    (!q || x.name.includes(q) || x.sku.toLowerCase().includes(q.toLowerCase()))
    && (filter === 'all' || (filter === 'issue' ? x.issues.length > 0 : (x.margin ?? 0) < 0)));
  const rawName = useMemo(() => new Map(fixed.raws.map((r) => [skuKey(r.sku), r.name])), [fixed]);
  const tabInfo = tasks.find((x) => x.tabId === taskTab);
  const r = out?.result;
  const counts = r ? resultCounts(r) : null;
  const left = r?.rows.filter((x) => x.state === 'rejected' || x.state === 'diff') ?? [];

  return (
    <div className="space-y-4" data-testid="recipe-step">
      <div className="flex justify-between items-center flex-wrap gap-2">
        <h2 className="text-lg font-bold">🍽 {t.title}</h2>
        <button onClick={p.onExit} disabled={busy} className="text-sm border border-slate-200 bg-white rounded-lg px-3 py-1.5" data-testid="recipe-exit">{t.exit}</button>
      </div>
      <div className="flex gap-2 flex-wrap">
        {(['a', 'b', 'c'] as const).map((k) => (
          <button key={k} onClick={() => setTab(k)} disabled={busy || (k === 'c' && !out && !busy)} data-testid={`recipe-tab-${k}`}
            className={`px-4 py-2 rounded-lg text-sm font-semibold border disabled:opacity-50 ${tab === k ? 'bg-indigo-600 text-white border-indigo-600' : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'}`}>
            {k === 'a' ? t.tabA : k === 'b' ? t.tabB : t.tabC}
          </button>
        ))}
      </div>

      {/* ===== A ===== */}
      {tab === 'a' && (
        <div className="space-y-4">
          <div className="grid md:grid-cols-2 gap-4">
            <div className={card}>
              <div className="flex justify-between items-center mb-2"><h3 className="font-semibold">{t.found}</h3><span className={pill('bg-emerald-50 text-emerald-700')}>{t.auto}</span></div>
              <div className="text-sm"><span className="text-slate-500">{t.layout}: </span><b data-testid="recipe-layout">{fixed.format === 'wide' ? t.wide(fixed.productSheet, fixed.rawSheet) : t.bom(fixed.productSheet)}</b></div>
            </div>
            <div className={card}>
              <h3 className="font-semibold mb-2">{t.summary}</h3>
              <div className="grid grid-cols-3 gap-2" data-testid="recipe-kpis">
                {[check.counts.products, check.counts.raws, check.counts.lines, check.counts.categories, check.counts.bad, check.counts.warn].map((n, i) => (
                  <div key={i} className="border border-slate-200 rounded-lg p-2">
                    <div className={`text-xl font-bold ${i === 4 && n ? 'text-red-700' : i === 5 && n ? 'text-amber-700' : ''}`}>{n.toLocaleString('en-US')}</div>
                    <div className="text-xs text-slate-500">{t.kpi[i]}</div>
                  </div>
                ))}
              </div>
            </div>
          </div>

          <div className={card} data-testid="recipe-checks">
            <h3 className="font-semibold mb-2">{t.checks}</h3>
            {!check.issues.length && <div className="text-sm text-emerald-700">✓ {t.allOk}</div>}
            {[...byCode].map(([code, list]) => {
              const bad = BLOCKING.has(code);
              return (
                <div key={code} className="py-2 border-b border-slate-100 last:border-0" data-testid={`issue-${code}`}>
                  <div className="flex justify-between items-center gap-2 flex-wrap">
                    <div className="flex items-center gap-2">
                      <span className={pill(bad ? 'bg-red-50 text-red-700' : 'bg-amber-50 text-amber-700')}>{bad ? '!' : '?'} {list.length}</span>
                      <b className="text-sm">{t.issue[code]}</b>
                    </div>
                    {code === 'dup-ing' && <button className="text-sm border border-slate-200 rounded-md px-2 py-1" data-testid="fix-merge"
                      onClick={() => setFixes((f) => ({ ...f, merge: [...new Set([...f.merge, ...list.map((i) => i.sku)])] }))}>{t.merge}</button>}
                    {code === 'no-sku' && <button className="text-sm border border-slate-200 rounded-md px-2 py-1" data-testid="fix-gensku"
                      onClick={() => setFixes((f) => ({ ...f, genSku: true }))}>{t.genSku} ({generatedSkus(fixed).size})</button>}
                  </div>
                  <div className="text-xs text-slate-500 mt-1 flex flex-wrap gap-x-3 gap-y-1">
                    {list.slice(0, 12).map((i, k) => (
                      <span key={k} className="flex items-center gap-1">
                        <span dir="ltr" className="font-mono">{i.sku}{i.ing ? ` · ${i.ing}` : ''}</span>
                        {i.code === 'negative-margin' && <span>({money(i.cost)} &gt; {money(i.price)})</span>}
                        {i.code === 'no-qty' && i.index !== undefined && (
                          <input type="number" min={0} step="any" placeholder={t.fixQty} aria-label={`${t.fixQty} — ${i.sku}`} className="w-24 border border-slate-200 rounded px-1 py-0.5" data-testid={`fix-qty-${i.sku}-${i.index}`}
                            onChange={(e) => { const v = Number(e.target.value); setFixes((f) => { const qty = { ...f.qty }; if (v > 0) qty[`${i.sku}#${i.index}`] = v; else delete qty[`${i.sku}#${i.index}`]; return { ...f, qty }; }); }} />
                        )}
                      </span>
                    ))}
                    {list.length > 12 && <span>{t.moreRows(list.length - 12)}</span>}
                  </div>
                </div>
              );
            })}
          </div>

          <div className={card}>
            <div className="flex justify-between items-center flex-wrap gap-2 mb-2">
              <h3 className="font-semibold">{t.products}</h3>
              <div className="flex gap-2 items-center flex-wrap">
                <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t.search} aria-label={t.search} className="border border-slate-200 rounded-md px-2 py-1 text-sm" />
                {(['all', 'issue', 'neg'] as const).map((k) => (
                  <button key={k} onClick={() => setFilter(k)} className={`text-sm px-3 py-1 rounded-full border ${filter === k ? 'bg-slate-800 text-white border-slate-800' : 'border-slate-200'}`}>
                    {k === 'all' ? t.fAll : k === 'issue' ? t.fIssue : t.fNeg}
                  </button>
                ))}
              </div>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-sm" data-testid="recipe-table">
                <thead><tr className="text-slate-500 bg-slate-50">{t.cols.map((c) => <th key={c} className="text-start p-2">{c}</th>)}</tr></thead>
                <tbody>
                  {shown.slice(0, SHOW).map((x) => {
                    const k = `${x.row}`;
                    const bad = x.issues.some((c) => BLOCKING.has(c));
                    return (
                      <React.Fragment key={k}>
                        <tr className={`border-t border-slate-100 cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-sky-500 ${bad ? 'bg-red-50/50' : ''}`} {...expandRowProps(open === k, () => setOpen(open === k ? null : k))}>
                          <td className="p-2 font-mono" dir="ltr">{x.sku || `#${x.row}`}</td><td className="p-2">{x.name}</td><td className="p-2">{x.category}</td>
                          <td className="p-2">{money(x.price)}</td><td className="p-2">{x.ing.length}</td><td className="p-2">{money(x.cost, 3)}</td>
                          <td className={`p-2 ${(x.margin ?? 0) < 0 ? 'text-red-700 font-bold' : ''}`}>{x.margin === null ? '—' : `${Math.round(x.margin * 100)}%`}</td>
                          <td className="p-2">{x.issues.length ? <span className={pill(bad ? 'bg-red-50 text-red-700' : 'bg-amber-50 text-amber-700')}>{t.issue[x.issues[0]]}</span> : <span className={pill('bg-emerald-50 text-emerald-700')}>{t.ready}</span>}</td>
                        </tr>
                        {open === k && (
                          <tr><td colSpan={8} className="p-2 bg-indigo-50/30">
                            <div className="flex flex-wrap gap-2">{x.ing.map((g, gi) => <span key={gi} className="border border-slate-200 bg-white rounded px-2 py-0.5 text-xs"><span dir="ltr" className="font-mono">{g.sku}</span> {rawName.get(skuKey(g.sku)) ?? ''} · <b>{g.qty ?? '—'}</b></span>)}</div>
                          </td></tr>
                        )}
                      </React.Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
            {shown.length > SHOW && <div className="text-sm text-slate-500 mt-1">{t.moreRows(shown.length - SHOW)}</div>}
            <div className="text-xs text-slate-500 mt-2">{t.clickRow}</div>
          </div>
          <div className="flex justify-end">
            <button onClick={() => setTab('b')} className="bg-indigo-600 text-white font-semibold px-5 py-2 rounded-lg flex items-center gap-2" data-testid="recipe-to-plan">{t.next} <Arrow size={16} /></button>
          </div>
        </div>
      )}

      {/* ===== B ===== */}
      {tab === 'b' && (
        <div className="space-y-4">
          {!ext ? <div className={`${card} text-slate-600`} data-testid="recipe-ext-only">{t.extOnly}</div> : (
            <div className="grid md:grid-cols-2 gap-4">
              <div className={card}>
                <div className="flex justify-between items-center mb-2">
                  <h3 className="font-semibold">{t.zohoTask}</h3>
                  <button onClick={() => void loadTasks()} disabled={busy} className="text-sm border border-slate-200 rounded-md px-2 py-1 flex items-center gap-1"><RefreshCw size={14} /> {t.refresh}</button>
                </div>
                {tasks.length === 0 ? <div className="text-sm text-slate-500">{t.noTasks}</div> : (
                  <>
                    {tasks.length > 1 && (
                      <select aria-label={t.zohoTask} className="border border-slate-200 rounded-md px-2 py-1 text-sm mb-2 w-full" value={taskTab ?? ''} onChange={(e) => setTaskTab(Number(e.target.value))}>
                        {tasks.map((x) => <option key={x.tabId} value={x.tabId}>{x.title || x.recordId}</option>)}
                      </select>
                    )}
                    <div className="text-sm"><b>{conn?.task.name || tabInfo?.title || tabInfo?.recordId}</b> <span dir="ltr" className="text-slate-500">{conn?.task.email ?? ''}</span></div>
                  </>
                )}
                <div className="mt-2">
                  {(Object.keys(t.steps) as ConnStep[]).map((k) => (
                    <div key={k} className="flex items-center gap-2 py-1 text-sm" data-testid={`rconn-${k}`} data-state={dots[k]}>{DOT[dots[k]]} {t.steps[k]}</div>
                  ))}
                </div>
                {needClientId && (
                  <div className="flex gap-2 mt-2">
                    <input id="recipe-client-id" aria-label={t.clientId} value={clientId} onChange={(e) => setClientId(e.target.value)} placeholder={t.clientId} className="border border-slate-200 rounded-md px-2 py-1 text-sm flex-1" dir="ltr" />
                    <button onClick={() => void setPlatformClientId(clientId).then(() => { setNeedClientId(false); void connect(); })} className="border border-slate-200 rounded-md px-3 py-1 text-sm">{t.save}</button>
                  </div>
                )}
                {connErr && !needClientId && <div role="alert" className="text-sm text-red-700 mt-2" data-testid="rconn-error">{connErr}</div>}
                <button onClick={() => void connect()} disabled={busy || !tabInfo} data-testid="recipe-connect" className="mt-3 bg-indigo-600 disabled:opacity-50 text-white text-sm font-semibold px-3 py-1.5 rounded-lg">{conn ? t.reconnect : t.connect}</button>
              </div>

              {plan && (
                <div className={card} data-testid="recipe-plan">
                  <h3 className="font-semibold mb-2">{t.order}</h3>
                  {[
                    { n: 1, title: t.oRaws(plan.newRaws.length, check.counts.raws), why: t.oRawsWhy, id: 'plan-raws' },
                    { n: 2, title: t.oCats(plan.newCategories.length), why: plan.newCategories.slice(0, 8).join(' · '), id: 'plan-cats' },
                    { n: 3, title: t.oCreate(useFirst ? Math.min(firstN, plan.create.length) : plan.create.length), why: t.oCreateWhy, id: 'plan-create' },
                    { n: 4, title: t.oVerify, why: t.oVerifyWhy, id: 'plan-verify' },
                  ].map((s) => (
                    <div key={s.n} className="flex gap-3 py-2 border-b border-dashed border-slate-200 last:border-0" data-testid={s.id}>
                      <span className="w-6 h-6 rounded-full bg-slate-100 text-slate-500 grid place-items-center text-xs font-bold shrink-0">{s.n}</span>
                      <div><b className="text-sm">{s.title}</b><div className="text-xs text-slate-500">{s.why}</div></div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {plan && (
            <div className="grid md:grid-cols-2 gap-4">
              <div className={`${card} space-y-2`}>
                {plan.existing.length > 0 && <div className="bg-amber-50 border border-amber-200 rounded-lg p-3 text-sm" data-testid="plan-existing"><b>{t.existing(plan.existing.length)}</b><div className="text-xs mt-1">{t.existingRule}</div></div>}
                {plan.costDiffs.length > 0 && <div className="bg-amber-50 border border-amber-200 rounded-lg p-3 text-sm" data-testid="plan-costdiff"><b>{t.costDiff(plan.costDiffs.length)}</b><div className="text-xs mt-1">{t.costRule}</div></div>}
                {plan.missing.length > 0 && <div className="bg-red-50 border border-red-200 rounded-lg p-3 text-sm text-red-800" data-testid="plan-missing">{t.missing(plan.missing.length)}<div className="text-xs mt-1" dir="ltr">{plan.missing.slice(0, 10).map((m) => m.sku).join(', ')}</div></div>}
                <div>
                  <b className="text-sm">{t.tax}</b>
                  {vat ? <div className="text-sm mt-1"><span className={pill('bg-emerald-50 text-emerald-700')}>{t.taxVat(vat)}</span></div> : (
                    <div className="mt-1">
                      <div className="text-xs text-slate-500 mb-1">{t.taxAsk}</div>
                      <div className="flex gap-2">
                        {(['S', 'OOS'] as const).map((k) => (
                          <button key={k} onClick={() => setTaxPick(k)} disabled={busy} data-testid={`recipe-tax-${k}`}
                            className={`text-sm rounded-lg border px-3 py-1.5 ${taxPick === k ? 'border-indigo-500 bg-indigo-50' : 'border-slate-200'}`}>{k === 'S' ? t.taxS : t.taxOos}</button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              </div>
              <div className={`${card} space-y-3`}>
                <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={dry} onChange={(e) => setDry(e.target.checked)} disabled={busy} data-testid="recipe-dry" /> {t.dry}</label>
                <label className="flex items-center gap-2 text-sm flex-wrap">
                  <input type="checkbox" checked={useFirst} onChange={(e) => setUseFirst(e.target.checked)} disabled={busy} data-testid="recipe-first" /> {t.firstN}
                  <input type="number" min={1} aria-label={t.firstN} value={firstN} onChange={(e) => setFirstN(Math.max(1, Number(e.target.value) || 1))} disabled={busy || !useFirst} className="w-16 border border-slate-200 rounded px-1 py-0.5" data-testid="recipe-first-n" /> {t.firstNEnd}
                </label>
                {blockers.length > 0 && <div className="text-sm text-red-700" data-testid="recipe-blockers">⛔ {blockers.map((b) => t.blocked[b]).join(' · ')}</div>}
                <button onClick={() => void start()} disabled={busy || blockers.length > 0} data-testid="recipe-start" className="bg-indigo-600 disabled:opacity-50 text-white font-semibold px-5 py-2 rounded-lg">{dry ? t.startDry : t.start}</button>
                <div className="text-xs text-slate-500">{t.safe}</div>
              </div>
            </div>
          )}
          <div className="flex justify-start">
            <button onClick={() => setTab('a')} disabled={busy} className="border border-slate-200 bg-white px-4 py-2 rounded-lg flex items-center gap-2"><BackArrow size={16} /> {t.back}</button>
          </div>
        </div>
      )}

      {/* ===== C ===== */}
      {tab === 'c' && (
        <div className="space-y-4">
          <div className={card} data-testid="recipe-progress">
            <div className="flex justify-between items-center mb-2">
              <h3 className="font-semibold">{t.progress}</h3>
              {busy && <button onClick={() => { stopRef.current = true; setStopping(true); }} disabled={stopping} className="text-sm border border-slate-200 rounded-md px-2 py-1 flex items-center gap-1" data-testid="recipe-stop"><Pause size={14} /> {stopping ? t.stopping : t.stop}</button>}
            </div>
            {STEPS.map((s) => {
              const e = events[s];
              return (
                <div key={s} className="flex items-center gap-3 py-2 border-b border-dashed border-slate-200 last:border-0" data-testid={`rstep-${s}`} data-state={e?.state ?? 'wait'}>
                  {DOT[e?.state ?? 'wait']}
                  <div className="flex-1">
                    <b className="text-sm">{t.stepN[s]}</b>
                    {e?.total ? <div className="h-2 bg-slate-100 rounded mt-1 overflow-hidden"><div className="h-full bg-indigo-500" style={{ width: `${Math.round(((e.done ?? 0) / e.total) * 100)}%` }} /></div> : null}
                  </div>
                  <span className="text-xs text-slate-500">{e?.total ? `${e.done ?? 0}/${e.total}` : ''}</span>
                </div>
              );
            })}
          </div>

          {r && counts && (
            <>
              <div className="grid grid-cols-2 md:grid-cols-5 gap-3" data-testid="recipe-counts">
                {[[r.dry ? counts.dry : counts.created, t.rowState[r.dry ? 'dry' : 'created']], [counts.updated, t.rowState.updated], [counts.diff, t.rowState.diff], [counts.rejected, t.rowState.rejected], [r.rawsCreated, t.stepN.raws]].map(([n, l], i) => (
                  <div key={i} className={card}><div className="text-2xl font-bold">{n}</div><div className="text-xs text-slate-500">{l}</div></div>
                ))}
              </div>

              {left.length > 0 && (
                <div className={card} data-testid="recipe-left">
                  <div className="flex justify-between items-center mb-2">
                    <h3 className="font-semibold">{t.leftTitle}</h3>
                    {!r.dry && counts.rejected > 0 && <button onClick={() => setTab('b')} disabled={busy} className="text-sm border border-slate-200 rounded-md px-2 py-1">{t.retry}</button>}
                  </div>
                  <table className="w-full text-sm"><tbody>
                    {left.slice(0, SHOW).map((x) => (
                      <tr key={x.sku} className="border-t border-slate-100"><td className="p-2 font-mono" dir="ltr">{x.sku}</td><td className="p-2">{x.name}</td>
                        <td className="p-2"><span className={pill(x.state === 'rejected' ? 'bg-red-50 text-red-700' : 'bg-amber-50 text-amber-700')}>{t.rowState[x.state]}</span></td><td className="p-2 text-xs text-slate-600">{x.message}</td></tr>
                    ))}
                  </tbody></table>
                </div>
              )}

              <div className={card} data-testid="recipe-match">
                <div className="flex justify-between items-center flex-wrap gap-2 mb-2">
                  <h3 className="font-semibold">{t.match}</h3>
                  <div className="flex items-center gap-2 flex-wrap">
                    {r.match && <span className={pill(r.match.bad ? 'bg-red-50 text-red-700' : 'bg-emerald-50 text-emerald-700')}>{t.matchKpi(r.match.ok, r.match.ok + r.match.bad)}</span>}
                    {r.match && <span className={pill(r.match.lineBad ? 'bg-red-50 text-red-700' : 'bg-emerald-50 text-emerald-700')}>{t.lineKpi(r.match.lineOk, r.match.lineOk + r.match.lineBad)}</span>}
                    <button onClick={() => downloadBytes(reportBytes(), reportName(), XLSX_MIME)} className="bg-indigo-600 text-white text-sm font-semibold px-3 py-1.5 rounded-lg flex items-center gap-1" data-testid="recipe-report"><Download size={14} /> {t.report}</button>
                  </div>
                </div>
                {r.match && (r.match.bad ? (
                  <table className="w-full text-sm"><tbody>
                    {r.match.products.filter((m) => !m.ok).slice(0, SHOW).map((m) => (
                      <tr key={m.sku} className="border-t border-slate-100 bg-red-50/40"><td className="p-2 font-mono" dir="ltr">{m.sku}</td><td className="p-2">{m.name}</td><td className="p-2 text-xs">{m.reasons.join('، ')}</td></tr>
                    ))}
                  </tbody></table>
                ) : <div className="text-sm text-emerald-700">✓ {t.allMatch}</div>)}
              </div>

              <div className={card} data-testid="recipe-note">
                <h3 className="font-semibold mb-2">{t.note}</h3>
                <textarea aria-label={t.note} value={noteText} onChange={(e) => setNoteText(e.target.value)} rows={9} className="w-full border border-slate-200 rounded-lg p-2 text-sm" data-testid="recipe-note-text" dir="rtl" />
                <div className="flex items-center gap-3 mt-2 flex-wrap">
                  <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={flag} onChange={(e) => setFlag(e.target.checked)} /> {t.flag}</label>
                  <span className="flex-1" />
                  {r.dry ? <span className="text-sm text-slate-500">{t.dryNoPost}</span> : (
                    <button onClick={() => void post()} disabled={busy || posted} className="bg-emerald-600 disabled:opacity-60 text-white text-sm font-semibold px-3 py-1.5 rounded-lg" data-testid="recipe-post">{posted ? t.posted : t.post}</button>
                  )}
                </div>
              </div>
            </>
          )}
          <div className="flex justify-start">
            <button onClick={() => setTab('b')} disabled={busy} className="border border-slate-200 bg-white px-4 py-2 rounded-lg flex items-center gap-2"><BackArrow size={16} /> {t.back}</button>
          </div>
        </div>
      )}
    </div>
  );
};

export default RecipeStep;
