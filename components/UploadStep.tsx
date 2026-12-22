/**
 * Auto Import — phase 5: upload to the merchant's account (extension only).
 *
 *   A. Connect — the open Zoho task → backdoor link → login → the account's
 *      settings (VAT number, tax, branches) and products.
 *   B. Plan — existing products (asked every time, with a report for the
 *      client), delete-all (asked every time), the order, and a confirmation.
 *   C. Upload and result — progress, rejected rows with a suggested fix and a
 *      re-upload, the Zoho note (the userscript's format) with the summary
 *      image and attachments, FLAG.
 *
 * Nothing changes on the platform or in Zoho without a click. Tokens stay in
 * memory for this page only.
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, Download, Link2, RefreshCw, Sparkles, Upload, CheckCircle2, XCircle, Loader2, Circle, AlertTriangle } from 'lucide-react';
import type { LogEntry } from '../types';
import type { OutputFile, FileKind, Cell } from '../utils/core/output';
import { fieldColumn } from '../utils/core/output';
import {
  existingReport, matchExisting, renumberGenerated, planUpload, suggestFix, zohoNote, noteTitle, shouldFlag, arStamp, namelessFileName, namelessSheet,
  NO_CHOICES, type AccountProduct, type UploadChoices, type UploadStep as PlanStep, type UploadResult,
} from '../utils/core/upload';
import { isValidVatNumber, TAX_OOS } from '../utils/core/tax';
import { isNamelessName } from '../utils/core/validate';
import { isExtension, zohoTaskTabs, setPlatformClientId, type ZohoTaskTab } from '../services/rewaa/chromeBridge';
import { MAX_NOTE_ATTACHMENTS, type ZohoFile } from '../services/rewaa/zoho';
import { connectAccount, NeedClientId, type Conn, type ConnStep, type Dot } from '../services/rewaa/connect';
import type { ImportLocations } from '../services/rewaa/platform';
import { runUpload, dryRunUpload, addedRows, type RunEvent, type RunOutput, type StepState, type Rejected } from '../services/rewaa/runUpload';
import { parseLocaleNumber } from '../utils/core/numbers';
import { summaryJpeg } from '../services/summaryImage';
import { rowsWorkbook, workbookBytes } from '../services/outputWorkbook';
import { downloadBytes, XLSX_MIME } from '../services/download';
import { bytesToBase64 } from '../utils/zohoBridge';
import { generateText } from '../services/geminiService';
import type { BuiltOutputs } from './OutputStep';
import LearnPanel, { type GroupRows } from './LearnPanel';
import { groupRejections, recordUpload, countFixed, matchRule, fixFor, builtinAsRule, clientKey, type RejectGroup } from '../utils/core/learning';
import { useLearning, updateLearning } from '../services/learningStore';
import { arPlural, arRows, arProducts, arExisting, enCount } from '../utils/core/plural';

export interface AccountInfo {
  taskVat: string;
  platformVat: string;
  branches: string[];
  /** The client's hash (phase 7 rules limited to one client). */
  client?: string;
}

interface Props {
  lang: 'ar' | 'en';
  addLog: (msg: string, type?: LogEntry['type']) => void;
  outputs: BuiltOutputs | null;
  /** Account facts found when connecting (VAT numbers, branches) — phases 3 and 4 use them. */
  onAccount: (a: AccountInfo) => void;
  /** True while something runs on the platform — the phase stepper is locked. */
  onBusy: (busy: boolean) => void;
  /** The run's result (behavior log): the result and the rejection groups. */
  onResult?: (r: UploadResult, groups: readonly RejectGroup[]) => void;
  onBack: () => void;
  onFixTax: () => void;
  /** The account read in phase 1 — used instead of connecting here. */
  conn?: Conn | null;
  /** A multi-branch merchant: the import request follows the branches (count, same prices). */
  locations?: ImportLocations;
  /** The file came from the OCR tool: say so next to the dry run. */
  fromOcr?: boolean;
}


const T = {
  ar: {
    extOnly: 'الرفع يشتغل من إضافة Chrome (Rewaa Helper) بس — هنا تقدر تنزّل الملفات من المرحلة 4 وترفعها يدوي.',
    tabA: 'أ. الربط بالحساب', tabB: 'ب. خطة الرفع', tabC: 'ج. الرفع والنتيجة',
    zohoTask: 'التاسك في Zoho', pickTask: 'افتح صفحة التاسك (AccountSetup DataUpload) في Zoho ثم اضغط تحديث.', refresh: 'تحديث',
    noTasks: 'ما لقيت تاسك مفتوح في Zoho.', task: 'التاسك', email: 'البريد', taskVat: 'الرقم الضريبي في التاسك', notWritten: 'غير مكتوب',
    openAccount: 'فتح حساب التاجر', connect: 'اربط بالحساب', reconnect: 'أعد الربط',
    steps: {
      task: ['قراءة التاسك', 'البريد والرقم الضريبي — من صفحة Zoho المفتوحة'],
      link: ['الرابط الخلفي', 'من ملاحظات التاسك — أو رابط جديد من لوحة الأدمن. ما يمر على أي خدمة خارجية.'],
      login: ['تسجيل الدخول', 'جلسة مؤقتة في الصفحة بس — ما تنحفظ.'],
      settings: ['قراءة الإعدادات', 'الفروع · الرقم الضريبي · الضريبة'],
      products: ['قراءة المنتجات الموجودة', 'عشان نعرف أي SKU موجود قبل الرفع'],
    } as Record<ConnStep, [string, string]>,
    clientId: 'معرّف تسجيل الدخول للمنصة (Client ID)', clientIdHint: 'مرة وحدة بس — ينحفظ في الإضافة. يتعبّى تلقائياً لو فيه تبويب مفتوح للمنصة وأنت مسجّل.', save: 'حفظ',
    linkHelp: 'ما فيه رابط صالح. اضغط "Backdoor" في التاسك، أو افتح admin.platform.rewaatech.com وسجّل دخول، ثم أعد الربط.',
    linkProblem: { 'other-email': 'الرابط اللي في الملاحظات لحساب ثاني — ما ينستخدم.', expired: 'الرابط منتهي أو باقي عليه أقل من 30 دقيقة.', 'capital-email': 'إيميل الرابط فيه حروف كبيرة — المنصة ما تقبله.', none: '' },
    found: 'اللي لقيناه في الحساب', branches: 'الفروع', platformVat: 'الرقم الضريبي في المنصة', tax: 'الضريبة الحالية', existingN: 'منتجات موجودة',
    sameSku: (n: number) => `منها ${n} بنفس SKU في ملفاتنا`,
    renumbered: (n: number) => `${arPlural(n, { zero: 'ولا رمز', one: 'رمز SKU مولّد واحد كان مستخدم', two: 'رمزين SKU مولّدين كانوا مستخدمين', few: '{n} رموز SKU مولّدة كانت مستخدمة', many: '{n} رمز SKU مولّد كانت مستخدمة' })} في الحساب — أعطيناها رموز جديدة`,
    oosExisting: (n: number) => `"غير خاضع للضريبة" يغيّر بعد ${arExisting(n)} في الحساب إلى VATEX-SA-OOS — مو منتجات الملف بس.`,
    changed: 'وش تغيّر بعد الربط',
    vatFound: (v: string) => `الضريبة: لقينا الرقم الضريبي ${v} ← كل المنتجات S (حتى اللي العميل كتب لها "لا").`,
    vatMismatch: (a: string, b: string) => `الرقم الضريبي في التاسك (${a}) يختلف عن المنصة (${b}) — الضريبة ما بتتغيّر، وبيطلع FLAG.`,
    branchesUpd: (b: string) => `الفروع: الملفات تجددت بأسماء الفروع — ${b}.`,
    existingWarn: (n: number) => `${arExisting(n)} في الحساب بنفس SKU — شوف خطة الرفع.`,
    next: 'التالي: خطة الرفع', back: 'رجوع',
    existingTitle: (n: number) => `المنتجات الموجودة في الحساب (${n})`, mustPick: 'لازم تختار — ما فيه اختيار افتراضي',
    existingWhy: 'نفس SKU موجود في الحساب. الأداة تسألك كل مرة وش تسوي فيها:',
    update: 'حدّثها (السعر والضريبة من ملف العميل)', skip: 'تجاهلها — لا تلمسها',
    cols: ['SKU', 'في ملف العميل', 'في الحساب', 'سعر البيع (ملف ← حساب)', 'الفرق'], same: 'مطابق', diff: { name: 'الاسم', price: 'السعر', barcode: 'الباركود' },
    more: (n: number) => `… و ${n} غيرها`, report: 'تقرير المنتجات الموجودة للعميل (Excel)',
    reportWhy: 'فيه كل المنتجات الموجودة: SKU · الاسم في الملف وفي الحساب · الأسعار · الباركود · وش الفرق — جاهز ترسله للعميل، وينرفق مع ملاحظة Zoho.',
    deleteTitle: 'حذف منتجات الحساب قبل الرفع', keep: 'لا — خلّ الموجود', wipe: 'احذف كل المنتجات',
    deleteWarn: '⛔ الحذف ما يتراجع عنه. لو اخترته، تكتب اسم الحساب للتأكيد، والأداة تنزّل نسخة من المنتجات الحالية قبل الحذف.',
    noProducts: 'الحساب ما فيه منتجات — ما يحتاج حذف.',
    order: 'ترتيب الرفع', orderCols: ['#', 'الخطوة', 'القالب', 'الصفوف', 'ملاحظة'],
    stepName: { tax: 'الضريبة', delete: 'حذف المنتجات', simple: 'المنتجات البسيطة', variable: 'المنتجات المتعددة', composite: 'المنتجات المركّبة', update: 'تحديث الموجود' } as Record<PlanStep['kind'], string>,
    leftOut: (n: number) => `${n} موجود — ما ينرفع`, afterSimple: 'بعد البسيط — مكوّناته لازم تكون موجودة', settings: 'إعدادات المنصة',
    blockers: { choices: 'اختر في الكروت فوق', tax: 'قرار الضريبة ناقص (المرحلة 3)', checks: 'فيه مشكلة حمراء في فحص المرحلة 4', 'no-files': 'ما فيه ملفات للرفع' },
    start: 'ابدأ الرفع', confirmTitle: 'تأكيد الرفع', confirmOn: (a: string) => `بترفع على حساب ${a}:`, notChosen: 'ما اخترت بعد', cancel: 'إلغاء',
    typeName: (a: string) => `اكتب "${a}" للتأكيد على الحذف`, deleteNo: 'بدون حذف', deleteYes: (n: number) => `حذف ${arProducts(n)} أولاً (تنزل نسخة قبل)`,
    existingLine: (n: number, c: string) => `المنتجات الموجودة (${n}): ${c}`, taxLine: (v: string) => (v ? `الضريبة: S — ${v}` : 'الضريبة: غير خاضع (VATEX-SA-OOS)'),
    sentRows: 'صف انرفع', accepted: 'انقبل', rejectedN: 'انرفض', verifyOk: 'التحقق: العدد مطابق', verifyBad: 'التحقق: فيه اختلاف',
    progress: 'تقدم الرفع', rejectedTitle: (n: number) => `الصفوف المرفوضة (${n})`, downloadRejected: 'تنزيل المرفوض', retry: 'صلّح وأعد رفع المرفوض',
    rejCols: ['الملف', 'الصف', 'المنتج', 'سبب رواء', 'اقتراح الأداة'], learn: '🧠 الأداة تتعلم من المرفوض: اللي تعرفه تصلحه في إعادة الرفع، واللي ما تعرفه علّمها مرة وحدة — والملف الجاي ينصلح قبل الرفع.',
    autoFilled: (n: number, k: number) => `الأداة عبّت ${n} إصلاح من اللي تعلّمته${k ? ` · ${arPlural(k, { zero: 'ولا صف', one: 'صف واحد بيتخطّى', two: 'صفين بيتخطّون', few: '{n} صفوف بتتخطّى', many: '{n} صف بيتخطّى' })}` : ''}`, skipRow: 'تخطّى', skipped: 'بيتخطّى', keepRow: 'ارفعه',
    fixTitle: 'صلّح الصفوف المرفوضة', fixUpload: 'ارفع المصلّح', noteTitle: 'ملاحظة Zoho', sameFormat: 'نفس صيغة سكربت Tampermonkey — محسّنة',
    noteText: 'نص الملاحظة', attachments: 'المرفقات', image: 'صورة الملخص', auto: 'تتولد تلقائياً',
    ai: 'اكتب ملخص بالذكاء الاصطناعي', aiWhy: 'الصورة تنرسم من نتيجة الرفع (نفس تصميم "قبل وبعد" في السكربت)، والذكاء الاصطناعي يكتب سطر الملخص بس.',
    flag: 'FLAG على التاسك', flagWhy: '(يحتاج مراجعة + منشن لصاحب التاسك)', copyVat: 'انسخ الرقم الضريبي من المنصة للتاسك',
    post: 'أضف الملاحظة للتاسك', posted: 'انضافت الملاحظة ✓', regen: 'أعد توليد الصورة', noteWhy: 'ما تنضاف إلا لما تضغط. نقل التاسك للمرحلة الجاية يكون في المرحلة 8.',
    stateTxt: { wait: 'بالانتظار', run: '…', done: 'تم', warn: 'فيه مرفوض', error: 'فشل', skip: 'ما اشتغل' } as Record<StepState, string>,
    fullUpload: 'ينرفع بقالب Full — المنصة ما تقبل Quick من الـ API (الملف اللي تنزّله يبقى Quick).',
    dropsSub: '⚠ قالب Full فيه عمود تصنيف واحد — التصنيفات الفرعية ما تنرفع.',
    backupDone: (n: string) => `نسخة المنتجات قبل الحذف: ${n}`,
    fromOcr: 'المصدر: OCR — ننصح بالتجربة أولاً لأي ملف مقروء من صور.',
    dry: 'تجربة فقط (Dry run)', dryWhy: 'يقرأ كل شي من Zoho والمنصة، وما يغيّر أي شي: لا ضريبة ولا حذف ولا رفع ولا تحديث ولا ملاحظة. النتيجة تقول وش كان بيصير.',
    dryBadge: 'تجربة', startDry: 'ابدأ التجربة', dryNoPost: 'تجربة — ما تنضاف', copy: 'نسخ النص',
    linkHelpDry: 'في التجربة ما نطلب رابط جديد من الأدمن. اضغط "Backdoor" في التاسك ثم أعد الربط.', needOutputs: 'افتح المرحلة 4 أول عشان تنبني الملفات.',
  },
  en: {
    extOnly: 'Uploading works from the Chrome extension (Rewaa Helper) only — here you can download the phase 4 files and upload them by hand.',
    tabA: 'A. Connect', tabB: 'B. Upload plan', tabC: 'C. Upload & result',
    zohoTask: 'Zoho task', pickTask: 'Open the task (AccountSetup DataUpload) in Zoho, then press refresh.', refresh: 'Refresh',
    noTasks: 'No Zoho task is open.', task: 'Task', email: 'Email', taskVat: 'VAT number on the task', notWritten: 'not written',
    openAccount: "Open the merchant's account", connect: 'Connect', reconnect: 'Connect again',
    steps: {
      task: ['Read the task', 'email and VAT number — from the open Zoho page'],
      link: ['Backdoor link', 'from the task notes — or a new one from the admin site. Never sent to another service.'],
      login: ['Log in', 'a temporary session in this page only — not saved.'],
      settings: ['Read the settings', 'branches · VAT number · tax'],
      products: ['Read the existing products', 'to know which SKUs exist before uploading'],
    } as Record<ConnStep, [string, string]>,
    clientId: 'Platform login client ID', clientIdHint: 'Once — saved in the extension. Filled in automatically when a logged-in platform tab is open.', save: 'Save',
    linkHelp: 'No valid link. Press "Backdoor" on the task, or open admin.platform.rewaatech.com and log in, then connect again.',
    linkProblem: { 'other-email': 'The link in the notes is for another account — not used.', expired: 'The link has expired or has less than 30 minutes left.', 'capital-email': 'The link email has capitals — the platform rejects it.', none: '' },
    found: 'Found in the account', branches: 'Branches', platformVat: 'VAT number on the platform', tax: 'Current tax', existingN: 'Existing products',
    sameSku: (n: number) => `${n} with the same SKU as our files`,
    renumbered: (n: number) => `${enCount(n, 'generated SKU')} ${n === 1 ? 'was' : 'were'} already used in the account — given a new code`,
    changed: 'What changed after connecting',
    vatFound: (v: string) => `Tax: VAT number ${v} found → every product S (even those the client marked "no").`,
    oosExisting: (n: number) => `"Not taxable" also switches ${enCount(n, 'product')} already in the account to VATEX-SA-OOS — not only the file's products.`,
    vatMismatch: (a: string, b: string) => `The task VAT number (${a}) differs from the platform (${b}) — tax will not change, FLAG.`,
    branchesUpd: (b: string) => `Branches: the files now use the branch names — ${b}.`,
    existingWarn: (n: number) => `${enCount(n, 'product')} already in the account with the same SKU — see the upload plan.`,
    next: 'Next: upload plan', back: 'Back',
    existingTitle: (n: number) => `Products already in the account (${n})`, mustPick: 'Choose — there is no default',
    existingWhy: 'Same SKU in the account. You are asked every time:',
    update: "Update them (price and tax from the client's file)", skip: 'Skip them — leave as they are',
    cols: ['SKU', 'In client file', 'In account', 'Retail price (file ← account)', 'Difference'], same: 'Same', diff: { name: 'Name', price: 'Price', barcode: 'Barcode' },
    more: (n: number) => `… and ${n} more`, report: 'Existing products report for the client (Excel)',
    reportWhy: 'Every existing product: SKU · name in file and account · prices · barcode · difference — ready to send to the client, and attached to the Zoho note.',
    deleteTitle: 'Delete the account products before uploading', keep: 'No — keep them', wipe: 'Delete all products',
    deleteWarn: '⛔ Deleting cannot be undone. If chosen, type the account name to confirm; a copy of the current products downloads first.',
    noProducts: 'The account has no products — nothing to delete.',
    order: 'Upload order', orderCols: ['#', 'Step', 'Template', 'Rows', 'Note'],
    stepName: { tax: 'Tax', delete: 'Delete products', simple: 'Simple products', variable: 'Variable products', composite: 'Composite products', update: 'Update existing' } as Record<PlanStep['kind'], string>,
    leftOut: (n: number) => `${n} exist — not uploaded`, afterSimple: 'after simple — its ingredients must exist', settings: 'Platform settings',
    blockers: { choices: 'choose in the cards above', tax: 'tax decision missing (phase 3)', checks: 'a red item in the phase 4 check', 'no-files': 'no files to upload' },
    start: 'Start upload', confirmTitle: 'Confirm upload', confirmOn: (a: string) => `Uploading to ${a}:`, notChosen: 'not chosen yet', cancel: 'Cancel',
    typeName: (a: string) => `Type "${a}" to confirm the delete`, deleteNo: 'No delete', deleteYes: (n: number) => `Delete ${enCount(n, 'product')} first (a copy downloads first)`,
    existingLine: (n: number, c: string) => `Existing products (${n}): ${c}`, taxLine: (v: string) => (v ? `Tax: S — ${v}` : 'Tax: not taxable (VATEX-SA-OOS)'),
    sentRows: 'rows sent', accepted: 'accepted', rejectedN: 'rejected', verifyOk: 'Verify: count matches', verifyBad: 'Verify: mismatch',
    progress: 'Progress', rejectedTitle: (n: number) => `Rejected rows (${n})`, downloadRejected: 'Download rejected', retry: 'Fix and re-upload rejected',
    rejCols: ['File', 'Row', 'Product', 'Rewaa reason', 'Suggested fix'], learn: '🧠 The tool learns from rejected rows: what it knows it fixes for the re-upload; teach it the rest once — the next file is fixed before the upload.',
    autoFilled: (n: number, k: number) => `The tool filled ${n} fixes it learned${k ? ` · ${enCount(k, 'row')} skipped` : ''}`, skipRow: 'skip', skipped: 'skipped', keepRow: 'upload',
    fixTitle: 'Fix the rejected rows', fixUpload: 'Upload the fixed rows', noteTitle: 'Zoho note', sameFormat: 'Same format as the Tampermonkey script — improved',
    noteText: 'Note text', attachments: 'Attachments', image: 'Summary image', auto: 'generated',
    ai: 'Write a summary with AI', aiWhy: 'The image is drawn from the upload result (the script\'s before/after design); the AI only writes the summary line.',
    flag: 'FLAG the task', flagWhy: '(needs review + mention the task owner)', copyVat: 'Copy the platform VAT number to the task',
    post: 'Add the note to the task', posted: 'Note added ✓', regen: 'Redraw image', noteWhy: 'Added only when you press. Moving the task on comes in phase 8.',
    stateTxt: { wait: 'waiting', run: '…', done: 'done', warn: 'rejected rows', error: 'failed', skip: 'not run' } as Record<StepState, string>,
    fullUpload: 'Uploaded as Full — the platform API does not take Quick (your download stays Quick).',
    dropsSub: '⚠ Full has one category column — subcategories are not uploaded.',
    backupDone: (n: string) => `Products copy before delete: ${n}`,
    fromOcr: 'Source: OCR — run a dry run first for any file read from images.',
    dry: 'Dry run', dryWhy: 'Reads everything from Zoho and the platform and changes nothing: no tax, delete, upload, update or note. The result says what would have happened.',
    dryBadge: 'dry run', startDry: 'Start dry run', dryNoPost: 'Dry run — not added', copy: 'Copy text',
    linkHelpDry: 'A dry run does not ask the admin site for a new link. Press "Backdoor" on the task, then connect again.', needOutputs: 'Open phase 4 first so the files are built.',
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
const fmt = (n: number | null | undefined) => (n === null || n === undefined ? '—' : n.toLocaleString('en-US'));

/** The fix table shows this many rejected rows at a time. */
const FIX_PAGE = 100;

const UploadStep: React.FC<Props> = (p) => {
  const t = T[p.lang];
  const ext = isExtension();
  const [tab, setTab] = useState<'a' | 'b' | 'c'>('a');
  const [tasks, setTasks] = useState<ZohoTaskTab[]>([]);
  const [taskTab, setTaskTab] = useState<number | null>(null);
  const [dots, setDots] = useState<Record<ConnStep, Dot>>({ task: 'wait', link: 'wait', login: 'wait', settings: 'wait', products: 'wait' });
  const [connErr, setConnErr] = useState('');
  const [needClientId, setNeedClientId] = useState(false);
  const [clientId, setClientId] = useState('');
  const [conn, setConn] = useState<Conn | null>(null);
  const [choices, setChoices] = useState<UploadChoices>(NO_CHOICES);
  const [confirm, setConfirm] = useState(false);
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  /** Dry run: read everything, change nothing. On by default. */
  const [dry, setDry] = useState(true);
  const [events, setEvents] = useState<Partial<Record<PlanStep['kind'], RunEvent>>>({});
  const [out, setOut] = useState<RunOutput | null>(null);
  const [runPlan, setRunPlan] = useState<PlanStep[]>([]);
  const [flag, setFlag] = useState(false);
  const [noteText, setNoteText] = useState('');
  const [aiLine, setAiLine] = useState('');
  const [aiBusy, setAiBusy] = useState(false);
  const [copyVat, setCopyVat] = useState(true);
  const [posted, setPosted] = useState(false);
  const [mention, setMention] = useState('');
  const [fixing, setFixing] = useState<Record<string, Record<number, string>> | null>(null);
  /** Rows shown in the fix table: 100 at a time (thousands of inputs would freeze the page). */
  const [fixShown, setFixShown] = useState(FIX_PAGE);
  /** Phase 7: rows the re-upload leaves out (a "skip" rule), and the learned rules that filled cells. */
  const [skipRows, setSkipRows] = useState<Set<string>>(new Set());
  const [filled, setFilled] = useState<{ cells: Set<string>; byRule: Record<string, number> }>({ cells: new Set(), byRule: {} });
  const learning = useLearning();
  const backupName = useRef('');

  useEffect(() => { p.onBusy(busy); }, [busy]); // eslint-disable-line react-hooks/exhaustive-deps
  // Phase 1 already read the account: start connected (the connect button reads it again if needed).
  useEffect(() => {
    if (!p.conn || p.conn === conn) return;
    setConn(p.conn);
    setCopyVat(!isValidVatNumber(p.conn.task.vat) && isValidVatNumber(p.conn.platformVat));
    setDots({ task: 'done', link: 'done', login: 'done', settings: 'done', products: 'done' });
    if (p.conn.task.ownerId) void p.conn.zoho.mention(p.conn.task.ownerId, p.conn.task.ownerName).then(setMention);
  // Adopt the phase 1 connection once when it arrives; later local state must not be reset.
  }, [p.conn]); // eslint-disable-line react-hooks/exhaustive-deps

  const loadTasks = async () => {
    try {
      const list = await zohoTaskTabs();
      setTasks(list);
      if (list.length && (taskTab === null || !list.some((x) => x.tabId === taskTab))) setTaskTab(list[0].tabId);
    } catch (e) { p.addLog(`Zoho: ${(e as Error).message}`, 'error'); }
  };
  useEffect(() => { if (ext) void loadTasks(); }, [ext]); // eslint-disable-line react-hooks/exhaustive-deps

  // Generated SKUs that the account already uses get a free code before anything is matched or uploaded.
  const renum = useMemo(() => {
    const built = p.outputs?.files ?? [];
    return conn ? renumberGenerated(built, conn.products) : { files: built, renamed: 0 };
  }, [p.outputs, conn]);
  const files = renum.files;
  const matches = useMemo(() => (conn ? matchExisting(files, conn.products) : []), [conn, files]);
  const plan = useMemo(() => planUpload({
    files, matches, accountProducts: conn?.variants.length ?? 0, choices, taxChange: !!conn,
    taxReady: p.outputs?.taxReady ?? false, checksBlocked: p.outputs?.blocked ?? false,
  }), [files, matches, conn, choices, p.outputs]);

  // ----- Connect -----
  const connect = async () => {
    const tabInfo = tasks.find((x) => x.tabId === taskTab);
    if (!tabInfo) return;
    setConnErr(''); setConn(null); setNeedClientId(false); setChoices(NO_CHOICES); setOut(null); setPosted(false);
    const d: Record<ConnStep, Dot> = { task: 'wait', link: 'wait', login: 'wait', settings: 'wait', products: 'wait' };
    setDots({ ...d });
    try {
      const c = await connectAccount(tabInfo, {
        dry,
        text: { noEmail: p.lang === 'ar' ? 'التاسك ما فيه Super admin email' : 'The task has no Super admin email', noLink: (pr, isDry) => `${t.linkProblem[pr]} ${isDry ? t.linkHelpDry : t.linkHelp}`.trim() },
        onStep: (k, v) => { d[k] = v; setDots({ ...d }); },
      });
      const taskVat = isValidVatNumber(c.task.vat) ? c.task.vat : '';
      setConn(c);
      setCopyVat(!taskVat && isValidVatNumber(c.platformVat));
      p.onAccount({ taskVat, platformVat: isValidVatNumber(c.platformVat) ? c.platformVat : '', branches: c.branches, client: clientKey(c.task.email) });
      if (c.task.ownerId) void c.zoho.mention(c.task.ownerId, c.task.ownerName).then(setMention);
      p.addLog(`${c.task.name}: ${fmt(c.variants.length)} products in the account`, 'info');
    } catch (e) {
      if (e instanceof NeedClientId) { setNeedClientId(true); setConnErr(t.clientId); return; }
      const msg = (e as Error).message;
      setConnErr(msg === 'email-mismatch' ? (p.lang === 'ar' ? 'إيميل الرابط غير إيميل التاسك — ما نكمل.' : 'The link email is not the task email — stopped.') : msg);
      p.addLog(`Connect: ${msg}`, 'error');
    }
  };

  const saveClientId = async () => { await setPlatformClientId(clientId); setNeedClientId(false); void connect(); };

  // ----- Report / downloads -----
  const accountLabel = conn?.task.accountName || conn?.task.email || '';
  const taskNo = conn?.task.name || 'task';
  const client = clientKey(conn?.task.email);
  const reportBytes = () => rowsWorkbook(existingReport(matches, choices.existing, p.lang), p.lang === 'ar' ? 'المنتجات الموجودة' : 'Existing products', p.lang === 'ar');
  const reportName = () => `existing-products-${taskNo}.xlsx`;
  const rejectedRows = (rs: readonly Rejected[]): Cell[][] => [
    [...t.rejCols],
    ...rs.map((r) => [r.kind, r.row ?? null, r.name ?? r.sku ?? '', r.message, suggestFix(r.message, p.lang) ?? '']),
  ];

  // ----- Run -----
  const vat = p.outputs?.vat ?? '';
  /** Account products a "not taxable" run also switches to OOS (runUpload does every variant). */
  const oosExisting = conn ? conn.variants.filter((v) => v.taxType && v.taxType !== TAX_OOS).length : 0;
  const start = async () => {
    if (!conn || !plan.canStart) return;
    setConfirm(false); setBusy(true); setOut(null); setPosted(false); setAiLine(''); setEvents({});
    try {
      if (choices.deleteAll && !dry) {
        backupName.current = `products-before-delete-${taskNo}.xlsx`;
        downloadBytes(rowsWorkbook(addedRows(conn.variants), 'Products', false), backupName.current, XLSX_MIME);
        p.addLog(t.backupDone(backupName.current), 'info');
      }
      setRunPlan(plan.steps);
      const res = await (dry ? dryRunUpload : runUpload)({
        platform: conn.platform, plan, existing: choices.existing, before: conn.variants.length, vat,
        platformVat: isValidVatNumber(conn.platformVat) ? conn.platformVat : '', bytesOf: workbookBytes, locations: p.locations,
        onEvent: (e) => setEvents((prev) => ({ ...prev, [e.step]: { ...prev[e.step], ...e } })),
      });
      if (p.outputs?.skipped) res.result.skippedRows = p.outputs.skipped;
      if (res.result.tax && p.outputs?.explicitOos) res.result.tax.explicitOos = p.outputs.explicitOos;
      // Real run: the products the platform actually created under the placeholder
      // name (not those skipped as existing or rejected). Dry run: what would go up.
      const nameless = res.result.dry ? (p.outputs?.nameless ?? 0) : res.added.filter((v) => isNamelessName(v.productName)).length;
      if (nameless) res.result.nameless = nameless;
      setOut(res);
      setFlag(shouldFlag(res.result));
      // Phase 7: every real upload is recorded — the rate, the rules that matched, new messages.
      // Grouped against the rules as they were before this upload (behavior log: known vs new messages).
      let groups: RejectGroup[] = [];
      if (!res.result.dry) {
        const sent = plan.steps.reduce((n, s) => n + (s.file?.rows.length ?? 0), 0);
        updateLearning((st) => { groups = groupRejections(res.rejected, st, clientKey(conn.task.email)); return recordUpload(st, { rows: sent, groups }); });
      }
      p.onResult?.(res.result, groups);
      p.addLog(`Upload: ${res.result.outcome} — ${fmt(res.result.products?.created)} created, ${res.result.rejected} rejected`, res.result.outcome === 'error' ? 'error' : 'success');
    } catch (e) {
      p.addLog(`Upload: ${(e as Error).message}`, 'error');
    } finally {
      setBusy(false);
      setTab('c');
    }
  };

  // ----- Note -----
  const attachments = useMemo(() => {
    if (!out) return [] as { file: ZohoFile; label: string }[];
    const list: { file: ZohoFile; label: string }[] = [];
    const nameless = out.added.filter((v) => isNamelessName(v.productName));
    try {
      const img = summaryJpeg({ result: out.result, accountName: accountLabel, taskNo, aiLine: aiLine || undefined, namelessListed: nameless.length > 0 });
      list.push({ file: { name: img.name, mime: 'image/jpeg', base64: img.base64 }, label: '🖼' });
    } catch { /* no canvas (tests) */ }
    if (out.added.length) list.push({ file: { name: `added-products-${taskNo}-${new Date().toISOString().slice(0, 10)}.xlsx`, mime: XLSX_MIME, base64: bytesToBase64(rowsWorkbook(addedRows(out.added), 'Added products')) }, label: '📊' });
    if (nameless.length) list.push({ file: { name: namelessFileName(taskNo), mime: XLSX_MIME, base64: bytesToBase64(rowsWorkbook(namelessSheet(nameless, p.outputs?.namelessRows, p.lang), p.lang === 'ar' ? 'بدون اسم' : 'Nameless', p.lang === 'ar')) }, label: '📙' });
    if (out.rejected.length) list.push({ file: { name: `rejected-rows-${taskNo}.xlsx`, mime: XLSX_MIME, base64: bytesToBase64(rowsWorkbook(rejectedRows(out.rejected), 'Rejected', p.lang === 'ar')) }, label: '⛔' });
    if (matches.length && !choices.deleteAll) list.push({ file: { name: reportName(), mime: XLSX_MIME, base64: bytesToBase64(reportBytes()) }, label: '📋' });
    return list.slice(0, MAX_NOTE_ATTACHMENTS);
  }, [out, aiLine, matches, choices]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!out) return;
    setNoteText(zohoNote({ ...out.result, attachments: attachments.map((a) => a.file.name) }, { flag, mention }));
  }, [out, flag, mention, attachments]);

  const writeAi = async () => {
    if (!out) return;
    setAiBusy(true);
    try {
      const r = out.result;
      const facts = { created: r.products?.created, rejected: r.rejected, reasons: [...new Set(out.rejected.map((x) => x.message))].slice(0, 5), existing: r.existing, total: r.products?.total, problems: r.problems };
      const s = await generateText(`اكتب جملة وحدة قصيرة بالعربي (أقل من 25 كلمة) تلخص نتيجة رفع منتجات لفريق الدعم. استخدم الأرقام الموجودة هنا فقط ولا تخترع أي رقم:\n${JSON.stringify(facts)}`);
      setAiLine(s.replace(/\s+/g, ' ').trim().slice(0, 220));
    } catch (e) {
      p.addLog(`AI: ${(e as Error).message}`, 'error');
    } finally { setAiBusy(false); }
  };

  const post = async () => {
    if (!conn || !out || out.result.dry) return;
    setBusy(true);
    try {
      if (copyVat && !isValidVatNumber(conn.task.vat) && isValidVatNumber(conn.platformVat)) await conn.zoho.setTaxNumber(conn.task.id, conn.platformVat);
      const id = await conn.zoho.addNote(conn.task.id, noteTitle(out.result), noteText);
      for (const a of attachments) await conn.zoho.attach(id, a.file);
      setPosted(true);
      p.addLog(t.posted, 'success');
    } catch (e) {
      p.addLog(`Zoho: ${(e as Error).message}`, 'error');
    } finally { setBusy(false); }
  };

  // ----- Fix and re-upload rejected -----
  const FIX_FIELDS = ['name', 'sku', 'barcode', 'category', 'retail_price', 'tax'] as const;
  const fixRows = useMemo(() => {
    if (!out) return [] as { kind: FileKind; file: OutputFile; row: number; r: Rejected }[];
    // SKU → first row, built once per file (not a full-file search per rejected row).
    const bySku = new Map<OutputFile, Map<string, number>>();
    const skuIndex = (file: OutputFile) => {
      let m = bySku.get(file);
      if (!m) {
        m = new Map();
        const c = fieldColumn(file, 'sku');
        if (c !== undefined) file.rows.forEach((x, i) => { const k = String(x[c] ?? '').trim(); if (!m!.has(k)) m!.set(k, i); });
        bySku.set(file, m);
      }
      return m;
    };
    return out.rejected.flatMap((r) => {
      if (r.kind === 'update') return [];
      const file = runPlan.find((s) => s.kind === r.kind)?.file;
      if (!file) return [];
      let row = r.sku ? skuIndex(file).get(r.sku) ?? -1 : -1;
      if (row < 0 && r.row) row = r.row - 2; // the result counts the header row
      const known = matchRule(learning, r.message, client);
      if (known?.kind === 'builtin' && known.rule.existing) return []; // already in the account — never re-uploaded
      return row >= 0 && row < file.rows.length ? [{ kind: r.kind, file, row, r }] : [];
    });
  }, [out, runPlan, learning, client]);

  // ----- Phase 7: group by message, teach, pre-fill the re-upload -----
  const groups = useMemo(() => (out ? groupRejections(out.rejected, learning, client) : []), [out, learning, client]);
  const LEARN_FIELDS = ['name', 'sku', 'barcode', 'category', 'subcategory', 'retail_price', 'wholesale_price', 'cost', 'qty', 'supplier', 'brand', 'unit', 'tax', 'description', 'image_urls'];
  const valuesOf = (file: OutputFile, row: number, fields: readonly string[]) => Object.fromEntries(fields.map((f) => [f, file.rows[row]?.[fieldColumn(file, f) ?? -1]]));
  const fixRowOf = useMemo(() => new Map(fixRows.map((fr) => [fr.r, fr])), [fixRows]);
  const rowsOf = (g: RejectGroup<Rejected>): GroupRows => {
    const mine = g.items.map((x) => fixRowOf.get(x));
    const file = mine.find(Boolean)?.file ?? runPlan.find((s) => s.kind === g.items[0]?.kind)?.file;
    const fields = file ? LEARN_FIELDS.filter((f) => fieldColumn(file, f) !== undefined) : [];
    const bad = new Set(mine.filter(Boolean).map((m) => m!.row));
    return {
      fields,
      rejected: mine.map((m) => (m ? valuesOf(m.file, m.row, fields) : {})),
      accepted: file ? file.rows.slice(0, 2000).map((_, i) => i).filter((i) => !bad.has(i)).map((i) => valuesOf(file, i, fields)) : [],
    };
  };
  /** The re-upload's cells, filled from the rules the tool knows. */
  const prefill = () => {
    const edits: Record<string, Record<number, string>> = {};
    const cells = new Set<string>(); const skip = new Set<string>(); const byRule: Record<string, number> = {};
    for (const fr of fixRows) {
      const m = matchRule(learning, fr.r.message, client);
      const rule = m?.kind === 'learned' ? m.rule : m ? builtinAsRule(m.rule) : undefined;
      if (!rule) continue;
      const key = `${fr.kind}:${fr.row}`;
      const col = rule.field ? fieldColumn(fr.file, rule.field) : undefined;
      const fix = fixFor(rule, col === undefined ? '' : fr.file.rows[fr.row][col], true);
      if (!fix) continue;
      if (fix.kind === 'skip') skip.add(key);
      else {
        const v = fix.kind === 'set' ? fix.value : fix.suggestion;
        if (col === undefined || v === undefined) continue;
        edits[key] = { ...(edits[key] ?? {}), [col]: v === null ? '' : String(v) };
        cells.add(`${key}:${col}`);
      }
      if (m?.kind === 'learned') byRule[m.rule.id] = (byRule[m.rule.id] ?? 0) + 1;
    }
    setSkipRows(skip); setFilled({ cells, byRule }); setFixing(edits);
  };
  const fixFields = useMemo(() => {
    const extra = new Set<string>();
    for (const fr of fixRows) {
      const m = matchRule(learning, fr.r.message, client);
      const f = m?.kind === 'learned' ? m.rule.field : m?.rule.field;
      if (f) extra.add(f);
    }
    return [...new Set<string>([...FIX_FIELDS, ...extra])];
  }, [fixRows, learning, client]); // eslint-disable-line react-hooks/exhaustive-deps
  const onTaught = (line: string) => {
    if (!out) return;
    const lg = out.result.learning ?? { firstRejected: out.rejected.length, retried: 0, retryOk: 0, rules: [] };
    setOut({ ...out, result: { ...out.result, learning: { ...lg, rules: [...lg.rules, line] } } });
    p.addLog(p.lang === 'ar' ? `قاعدة جديدة: ${line}` : `New rule: ${line}`, 'success');
  };

  const uploadFixed = async () => {
    if (!conn || !fixing || !out) return;
    setBusy(true);
    try {
      const byKind = new Map<FileKind, OutputFile>();
      for (const fr of fixRows) {
        const key = `${fr.kind}:${fr.row}`;
        if (skipRows.has(key)) continue;
        const edits = fixing[key] ?? {};
        const base = byKind.get(fr.kind) ?? { ...fr.file, rows: [], marks: [], source: [] };
        const row = [...fr.file.rows[fr.row]];
        for (const [col, v] of Object.entries(edits)) row[Number(col)] = v === '' ? null : v;
        base.rows.push(row); base.marks.push([]); base.source.push(fr.file.source[fr.row]);
        byKind.set(fr.kind, base);
      }
      const merchantId = await conn.platform.merchantId();
      const still: Rejected[] = out.rejected.filter((r) => r.kind === 'update');
      // (Rows of a kind with nothing to re-upload stay rejected — added after the loop.)
      let created = 0;
      const createdBy: Partial<Record<FileKind, number>> = {};
      const addedNow: RunOutput['added'] = [];
      for (const [kind, f] of byKind) {
        f.products = f.rows.length;
        const r = await conn.platform.importFile(workbookBytes(f), kind, f.rows.length, merchantId, undefined, p.locations);
        still.push(...r.rejected.map((x) => ({ ...x, kind })));
        // The rows of this kind that were not re-uploaded are still rejected.
        // (Skipped rows count as not re-uploaded.)
        still.push(...out.rejected.filter((x) => { const fr = fixRowOf.get(x); return x.kind === kind && !(fr && !skipRows.has(`${fr.kind}:${fr.row}`)); }));
        createdBy[kind] = f.rows.length - r.rejected.length;
        created += createdBy[kind] ?? 0;
        // Fixed rows that went up still without a name join the nameless list.
        const c = (k: string) => fieldColumn(f, k);
        const nc = c('name');
        if (nc !== undefined) {
          const bad = new Set(r.rejected.map((x) => x.sku).filter(Boolean));
          for (const row of f.rows) {
            const sku = String(row[c('sku') ?? -1] ?? '');
            if (isNamelessName(row[nc]) && !bad.has(sku)) {
              addedNow.push({ id: '', sku, productName: String(row[nc]), barcode: String(row[c('barcode') ?? -1] ?? ''), retailPrice: parseLocaleNumber(row[c('retail_price') ?? -1]) });
            }
          }
        }
        const left = still.filter((x) => x.kind === kind).length;
        setEvents((prev) => {
          const e = prev[kind];
          return e ? { ...prev, [kind]: { ...e, state: left ? 'warn' : 'done', done: (e.done ?? 0) + (createdBy[kind] ?? 0), rejected: left } } : prev;
        });
      }
      for (const x of out.rejected) if (x.kind !== 'update' && !byKind.has(x.kind as FileKind)) still.push(x);
      const total = await conn.platform.countVariants().catch(() => null);
      const P = out.result.products;
      const added = [...out.added, ...addedNow];
      const nameless = added.filter((v) => isNamelessName(v.productName)).length;
      const result = {
        ...out.result,
        nameless: nameless || out.result.nameless,
        rejected: still.length,
        outcome: still.length || out.result.problems.length ? out.result.outcome : 'ok' as const,
        products: P ? {
          ...P, created: P.created + created, total: total ?? P.total,
          simple: P.simple + (createdBy.simple ?? 0), variableRows: P.variableRows + (createdBy.variable ?? 0), composite: P.composite + (createdBy.composite ?? 0),
        } : P,
      };
      const sentAgain = [...byKind.values()].reduce((n, f) => n + f.rows.length, 0);
      const lg = out.result.learning ?? { firstRejected: out.rejected.length, retried: 0, retryOk: 0, rules: [] };
      setOut({ ...out, added, result: { ...result, learning: { ...lg, retried: lg.retried + sentAgain, retryOk: lg.retryOk + created } }, rejected: still });
      updateLearning((st) => countFixed(st, filled.byRule));
      setFixing(null);
      setFlag(shouldFlag(result));
      p.addLog(`Re-upload: ${created} created, ${still.length} still rejected`, still.length ? 'warning' : 'success');
    } catch (e) {
      p.addLog(`Re-upload: ${(e as Error).message}`, 'error');
    } finally { setBusy(false); }
  };

  const Arrow = p.lang === 'ar' ? ArrowLeft : ArrowRight;
  const BackArrow = p.lang === 'ar' ? ArrowRight : ArrowLeft;

  if (!ext) {
    return (
      <div className={`${card} text-slate-600`} data-testid="upload-ext-only">
        <Link2 className="inline me-2 text-slate-400" size={18} />{t.extOnly}
        <div className="mt-3"><button onClick={p.onBack} className="border border-slate-200 px-4 py-2 rounded-lg flex items-center gap-2"><BackArrow size={16} /> {t.back}</button></div>
      </div>
    );
  }
  if (!p.outputs) return <div className={`${card} text-slate-600`}>{t.needOutputs}</div>;

  const tabInfo = tasks.find((x) => x.tabId === taskTab);
  const choiceBtn = (on: boolean, onClick: () => void, label: string, id: string, danger = false) => (
    <button onClick={onClick} disabled={busy} data-testid={id}
      className={`text-start rounded-lg border px-3 py-2 text-sm flex items-center gap-2 ${on ? (danger ? 'border-red-500 bg-red-50' : 'border-indigo-500 bg-indigo-50') : 'border-slate-200 bg-white hover:bg-slate-50'}`}>
      <span className={`w-3.5 h-3.5 rounded-full border ${on ? (danger ? 'bg-red-500 border-red-500' : 'bg-indigo-600 border-indigo-600') : 'border-slate-400'}`} />{label}
    </button>
  );

  const r = out?.result;
  const sent = r?.products?.fileRows ?? 0;

  return (
    <div className="space-y-4" data-testid="upload-step">
      <div className="flex gap-2 flex-wrap">
        {(['a', 'b', 'c'] as const).map((k) => (
          <button key={k} onClick={() => setTab(k)} disabled={busy || (k !== 'a' && !conn)} data-testid={`upload-tab-${k}`}
            className={`px-4 py-2 rounded-lg text-sm font-semibold border disabled:opacity-50 ${tab === k ? 'bg-indigo-600 text-white border-indigo-600' : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'}`}>
            {k === 'a' ? t.tabA : k === 'b' ? t.tabB : t.tabC}
          </button>
        ))}
      </div>

      {/* ===== A: connect ===== */}
      {tab === 'a' && (
        <div className="space-y-4">
          <div className="grid md:grid-cols-2 gap-4">
            <div className={card}>
              <div className="flex justify-between items-center mb-3">
                <h3 className="font-semibold">{t.zohoTask}</h3>
                <button onClick={() => void loadTasks()} disabled={busy} className="text-sm border border-slate-200 rounded-md px-2 py-1 flex items-center gap-1"><RefreshCw size={14} /> {t.refresh}</button>
              </div>
              {tasks.length === 0 ? <div className="text-sm text-slate-500">{t.noTasks} {t.pickTask}</div> : (
                <>
                  {tasks.length > 1 && (
                    <select aria-label={t.zohoTask} className="border border-slate-200 rounded-md px-2 py-1 text-sm mb-2 w-full" value={taskTab ?? ''} onChange={(e) => setTaskTab(Number(e.target.value))} data-testid="task-picker">
                      {tasks.map((x) => <option key={x.tabId} value={x.tabId}>{x.title || x.recordId}</option>)}
                    </select>
                  )}
                  <table className="w-full text-sm">
                    <tbody>
                      <tr><td className="text-slate-500 py-1 w-2/5">{t.task}</td><td className="font-semibold">{conn?.task.name || tabInfo?.title || tabInfo?.recordId}</td></tr>
                      <tr><td className="text-slate-500 py-1">{t.email}</td><td dir="ltr" className="text-start">{conn?.task.email ?? '—'}</td></tr>
                      <tr><td className="text-slate-500 py-1">{t.taskVat}</td><td>{conn ? (conn.task.vat ? <span dir="ltr">{conn.task.vat}</span> : <span className={pill('bg-slate-100 text-slate-600')}>{t.notWritten}</span>) : '—'}</td></tr>
                    </tbody>
                  </table>
                </>
              )}
            </div>
            <div className={card}>
              <div className="flex justify-between items-center mb-2">
                <h3 className="font-semibold">{t.openAccount}</h3>
                <button onClick={() => void connect()} disabled={busy || !tabInfo} data-testid="connect" className="bg-indigo-600 disabled:opacity-50 text-white text-sm font-semibold px-3 py-1.5 rounded-lg">{conn ? t.reconnect : t.connect}</button>
              </div>
              {(Object.keys(t.steps) as ConnStep[]).map((k) => (
                <div key={k} className="flex items-center gap-3 py-2 border-b border-dashed border-slate-200 last:border-0" data-testid={`conn-${k}`} data-state={dots[k]}>
                  {DOT[dots[k]]}
                  <div className="flex-1"><div className="font-semibold text-sm">{t.steps[k][0]}</div><div className="text-xs text-slate-500">{t.steps[k][1]}</div></div>
                  {k === 'products' && conn && <span className={pill('bg-emerald-50 text-emerald-700')}>{fmt(conn.variants.length)}</span>}
                </div>
              ))}
              {connErr && <div role="alert" className="mt-2 bg-red-50 border border-red-200 rounded-lg p-2 text-sm text-red-800" data-testid="conn-error">{connErr}</div>}
              {needClientId && (
                <div className="mt-2 space-y-1">
                  <label className="text-sm font-semibold" htmlFor="client-id">{t.clientId}</label>
                  <div className="flex gap-2"><input id="client-id" dir="ltr" className="border border-slate-200 rounded-md px-2 py-1 text-sm flex-1" value={clientId} onChange={(e) => setClientId(e.target.value)} />
                    <button onClick={() => void saveClientId()} disabled={!clientId.trim()} className="bg-indigo-600 text-white text-sm px-3 rounded-md disabled:opacity-50">{t.save}</button></div>
                  <div className="text-xs text-slate-500">{t.clientIdHint}</div>
                </div>
              )}
            </div>
          </div>

          {conn && (
            <div className="grid md:grid-cols-2 gap-4">
              <div className={card}>
                <h3 className="font-semibold mb-2">{t.found}</h3>
                <table className="w-full text-sm"><tbody>
                  <tr><td className="text-slate-500 py-1 w-2/5">{t.branches}</td><td>{conn.branches.length ? conn.branches.map((b) => <span key={b} className={`${pill('bg-slate-100 text-slate-700')} me-1`}>{b}</span>) : '—'}</td></tr>
                  <tr><td className="text-slate-500 py-1">{t.platformVat}</td><td>{conn.platformVat ? <span dir="ltr">{conn.platformVat}</span> : '—'}</td></tr>
                  <tr><td className="text-slate-500 py-1">{t.tax}</td><td>{conn.taxCode || '—'}</td></tr>
                  <tr><td className="text-slate-500 py-1">{t.existingN}</td><td>{fmt(conn.variants.length)} <span className="text-slate-500">{matches.length ? `— ${t.sameSku(matches.length)}` : ''}</span>
                    {renum.renamed > 0 && <div className="text-xs text-amber-700" data-testid="renumbered">{t.renumbered(renum.renamed)}</div>}</td></tr>
                </tbody></table>
              </div>
              <div className={`${card} space-y-2 text-sm`} data-testid="what-changed">
                <h3 className="font-semibold">{t.changed}</h3>
                {isValidVatNumber(conn.task.vat) && isValidVatNumber(conn.platformVat) && conn.task.vat !== conn.platformVat
                  ? <div className="bg-amber-50 border border-amber-200 rounded-lg p-2 text-amber-900">⚠ {t.vatMismatch(conn.task.vat, conn.platformVat)}</div>
                  : vat ? <div className="bg-emerald-50 border border-emerald-200 rounded-lg p-2 text-emerald-900">✓ {t.vatFound(vat)}</div> : null}
                {!vat && p.outputs.taxReady && choices.deleteAll !== true && oosExisting > 0 && (
                  <div className="bg-amber-50 border border-amber-200 rounded-lg p-2 text-amber-900" data-testid="oos-existing">⚠ {t.oosExisting(oosExisting)}</div>
                )}
                {conn.branches.length > 0 && <div className="bg-emerald-50 border border-emerald-200 rounded-lg p-2 text-emerald-900">✓ {t.branchesUpd(conn.branches.map((b) => `${b} Quantity`).join('، '))}</div>}
                {matches.length > 0 && <div className="bg-amber-50 border border-amber-200 rounded-lg p-2 text-amber-900">⚠ {t.existingWarn(matches.length)}</div>}
              </div>
            </div>
          )}
          <div className="flex justify-between">
            <button onClick={p.onBack} disabled={busy} className="border border-slate-200 bg-white px-4 py-2 rounded-lg flex items-center gap-2"><BackArrow size={16} /> {t.back}</button>
            <button onClick={() => setTab('b')} disabled={!conn || busy} data-testid="to-plan" className="bg-indigo-600 disabled:opacity-50 text-white font-semibold px-5 py-2 rounded-lg flex items-center gap-2">{t.next} <Arrow size={16} /></button>
          </div>
        </div>
      )}

      {/* ===== B: plan ===== */}
      {tab === 'b' && conn && (
        <div className="space-y-4">
          {matches.length > 0 && !choices.deleteAll && (
            <div className={card} data-testid="existing-card">
              <div className="flex justify-between items-center flex-wrap gap-2"><h3 className="font-semibold">{t.existingTitle(matches.length)}</h3>
                {choices.existing === null && <span className={pill('bg-amber-50 text-amber-700')}>{t.mustPick}</span>}</div>
              <div className="text-xs text-slate-500 my-2">{t.existingWhy}</div>
              <div className="flex gap-2 flex-wrap">
                {choiceBtn(choices.existing === 'update', () => setChoices((c) => ({ ...c, existing: 'update' })), t.update, 'existing-update')}
                {choiceBtn(choices.existing === 'skip', () => setChoices((c) => ({ ...c, existing: 'skip' })), t.skip, 'existing-skip')}
              </div>
              <table className="w-full text-sm mt-3">
                <thead><tr className="bg-slate-50 text-slate-500">{t.cols.map((c) => <th key={c} className="text-start p-2 font-semibold">{c}</th>)}</tr></thead>
                <tbody>{matches.slice(0, 5).map((m) => (
                  <tr key={`${m.kind}:${m.fileRow}`} className="border-t border-slate-100">
                    <td className="p-2" dir="ltr">{m.sku}</td><td className="p-2">{m.fileName}</td><td className="p-2">{m.accountName}</td>
                    <td className="p-2">{fmt(m.filePrice)} ← {fmt(m.accountPrice)}</td>
                    <td className="p-2">{m.diffs.length ? m.diffs.map((d) => <span key={d} className={`${pill('bg-amber-50 text-amber-700')} me-1`}>{t.diff[d]}</span>) : <span className={pill('bg-emerald-50 text-emerald-700')}>{t.same}</span>}</td>
                  </tr>))}</tbody>
              </table>
              <div className="flex justify-between items-center mt-2 flex-wrap gap-2">
                <span className="text-xs text-slate-500">{matches.length > 5 ? t.more(matches.length - 5) : ''}</span>
                <button onClick={() => downloadBytes(reportBytes(), reportName(), XLSX_MIME)} data-testid="existing-report" className="border border-slate-200 rounded-md px-3 py-1.5 text-sm font-semibold flex items-center gap-1"><Download size={14} /> {t.report}</button>
              </div>
              <div className="text-xs text-slate-500 mt-1">{t.reportWhy}</div>
            </div>
          )}

          <div className={card} data-testid="delete-card">
            <div className="flex justify-between items-center flex-wrap gap-2"><h3 className="font-semibold">{t.deleteTitle}</h3>
              {conn.variants.length > 0 && choices.deleteAll === null && <span className={pill('bg-amber-50 text-amber-700')}>{t.mustPick}</span>}</div>
            {conn.variants.length === 0 ? <div className="text-sm text-slate-500 mt-2">{t.noProducts}</div> : (
              <>
                <div className="flex gap-2 flex-wrap my-2">
                  {choiceBtn(choices.deleteAll === false, () => setChoices((c) => ({ ...c, deleteAll: false })), t.keep, 'delete-no')}
                  {choiceBtn(choices.deleteAll === true, () => setChoices((c) => ({ ...c, deleteAll: true })), `${t.wipe} (${fmt(conn.variants.length)})`, 'delete-yes', true)}
                </div>
                <div className="bg-red-50 border border-red-200 rounded-lg p-2 text-sm text-red-900">{t.deleteWarn}</div>
              </>
            )}
          </div>

          <div className={card}>
            <h3 className="font-semibold mb-2">{t.order}</h3>
            <table className="w-full text-sm" data-testid="upload-order">
              <thead><tr className="bg-slate-50 text-slate-500">{t.orderCols.map((c) => <th key={c} className="text-start p-2 font-semibold">{c}</th>)}</tr></thead>
              <tbody>{plan.steps.map((s, i) => (
                <tr key={s.kind} className="border-t border-slate-100">
                  <td className="p-2">{i + 1}</td><td className="p-2 font-semibold">{t.stepName[s.kind]}</td>
                  <td className="p-2">{s.kind === 'tax' ? t.settings : s.file ? (s.file.template.startsWith('quick') ? `Quick — ${s.file.template.endsWith('ar') ? 'عربي' : 'EN'}` : s.file.template) : s.kind === 'update' ? 'Bulk Update' : '—'}</td>
                  <td className="p-2">{s.kind === 'tax' ? '—' : fmt(s.count)}</td>
                  <td className="p-2 text-slate-500">{s.leftOut ? t.leftOut(s.leftOut) : s.kind === 'composite' ? t.afterSimple : s.kind === 'tax' ? t.taxLine(vat) : ''}
                    {s.kind === 'simple' && s.file?.template === 'full-simple' && <div className="text-xs">{t.fullUpload}</div>}
                    {s.file?.droppedSubcategories && <div className="text-xs text-amber-700" data-testid="upload-drops-sub">{t.dropsSub}</div>}</td>
                </tr>))}</tbody>
            </table>
          </div>

          <label className={`flex items-start gap-2 rounded-xl border p-3 text-sm ${dry ? 'border-sky-300 bg-sky-50' : 'border-slate-200 bg-white'}`} data-testid="dry-card">
            <input type="checkbox" className="mt-1" checked={dry} disabled={busy} onChange={(e) => setDry(e.target.checked)} data-testid="dry-run" />
            <span><b>🧪 {t.dry}</b><br /><span className="text-slate-600">{t.dryWhy}</span>
              {p.fromOcr && <><br /><span className="inline-block mt-1 text-xs font-semibold px-2 py-0.5 rounded-full bg-indigo-50 text-indigo-700" data-testid="upload-from-ocr">📷 {t.fromOcr}</span></>}</span>
          </label>

          {!plan.canStart && <div className="bg-red-50 border border-red-200 rounded-lg p-3 text-sm text-red-800" data-testid="plan-blockers">⛔ {plan.blockers.map((b) => t.blockers[b]).join(' · ')}
            {plan.blockers.includes('tax') && <button onClick={p.onFixTax} className="ms-2 underline">{p.lang === 'ar' ? 'روح للضريبة' : 'Go to tax'}</button>}</div>}

          {confirm && (
            <div className="bg-white border border-slate-200 shadow-lg rounded-xl p-4 max-w-xl mx-auto" role="dialog" aria-modal="true" data-testid="confirm">
              <h3 className="font-semibold mb-1">{t.confirmTitle} {dry && <span className={pill('bg-sky-50 text-sky-700')}>🧪 {t.dryBadge}</span>}</h3>
              <div className="text-sm text-slate-500 mb-2">{t.confirmOn(`${accountLabel} (${conn.task.email})`)}</div>
              <ul className="list-disc ps-5 text-sm space-y-1 mb-3">
                <li>{plan.steps.filter((s) => s.file).map((s) => `${fmt(s.count)} ${t.stepName[s.kind]}`).join(' · ')}</li>
                {matches.length > 0 && !choices.deleteAll && <li>{t.existingLine(matches.length, choices.existing === 'update' ? t.update : choices.existing === 'skip' ? t.skip : t.notChosen)}</li>}
                {conn.variants.length > 0 && <li>{choices.deleteAll ? t.deleteYes(conn.variants.length) : t.deleteNo}</li>}
                <li>{t.taxLine(vat)}</li>
              </ul>
              {choices.deleteAll && !dry && (
                <div className="mb-3"><label className="text-sm" htmlFor="confirm-name">{t.typeName(accountLabel)}</label>
                  <input id="confirm-name" className="border border-slate-200 rounded-md px-2 py-1 w-full mt-1" value={typed} onChange={(e) => setTyped(e.target.value)} data-testid="confirm-name" /></div>
              )}
              <div className="flex justify-end gap-2">
                <button onClick={() => setConfirm(false)} className="border border-slate-200 px-4 py-2 rounded-lg">{t.cancel}</button>
                <button onClick={() => void start()} disabled={!plan.canStart || (!dry && choices.deleteAll === true && typed.trim() !== accountLabel.trim())} data-testid="start-upload"
                  className="bg-indigo-600 disabled:opacity-50 text-white font-semibold px-5 py-2 rounded-lg">{dry ? t.startDry : t.start}</button>
              </div>
            </div>
          )}

          <div className="flex justify-between">
            <button onClick={() => setTab('a')} disabled={busy} className="border border-slate-200 bg-white px-4 py-2 rounded-lg flex items-center gap-2"><BackArrow size={16} /> {t.back}</button>
            <button onClick={() => { setTyped(''); setConfirm(true); }} disabled={!plan.canStart || busy} data-testid="open-confirm" className="bg-indigo-600 disabled:opacity-50 text-white font-semibold px-5 py-2 rounded-lg flex items-center gap-2"><Upload size={16} /> {dry ? t.startDry : t.start}</button>
          </div>
        </div>
      )}

      {/* ===== C: run and result ===== */}
      {tab === 'c' && conn && (
        <div className="space-y-4">
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            <Kpi n={fmt(sent)} l={t.sentRows} />
            <Kpi n={fmt(r?.products?.created ?? 0)} l={t.accepted} tone="text-emerald-700" />
            <Kpi n={fmt(r?.rejected ?? 0)} l={t.rejectedN} tone={r?.rejected ? 'text-red-700' : 'text-slate-900'} />
            <Kpi n={r?.products?.verify === null || !r ? '—' : r.products?.verify ? '✓' : '✕'} l={r?.products?.verify === false ? t.verifyBad : t.verifyOk} tone={r?.products?.verify === false ? 'text-amber-700' : 'text-emerald-700'} />
          </div>

          {/* Screen readers hear each step's state as the upload moves on. */}
          <div className={card} role="status" aria-live="polite">
            <h3 className="font-semibold mb-2">{t.progress}</h3>
            {(runPlan.length ? runPlan : plan.steps).map((s) => {
              const e = events[s.kind];
              const state: StepState = e?.state ?? 'wait';
              const pct = e?.total ? Math.min(100, Math.round(((e.done ?? 0) / e.total) * 100)) : state === 'done' || state === 'warn' ? 100 : 0;
              return (
                <div key={s.kind} className="flex items-center gap-3 py-2 border-b border-dashed border-slate-200 last:border-0" data-testid={`run-${s.kind}`} data-state={state}>
                  {DOT[state]}
                  <div className="flex-1">
                    <div className="font-semibold text-sm">{t.stepName[s.kind]}</div>
                    <div className="h-2 rounded bg-slate-100 overflow-hidden mt-1"><div className={`h-full ${state === 'error' ? 'bg-red-500' : state === 'run' ? 'bg-indigo-500' : 'bg-emerald-500'}`} style={{ width: `${pct}%` }} /></div>
                    {e?.message && state === 'error' && <div className="text-xs text-red-700 mt-1">{e.message}</div>}
                  </div>
                  <span className={pill(state === 'warn' ? 'bg-amber-50 text-amber-700' : state === 'error' ? 'bg-red-50 text-red-700' : 'bg-slate-100 text-slate-700')}>
                    {e?.total ? `${fmt(e.done ?? 0)} / ${fmt(e.total)}${e.rejected ? ` · ${e.rejected} ✕` : ''}` : t.stateTxt[state]}
                  </span>
                </div>
              );
            })}
          </div>

          {out && out.rejected.length > 0 && (
            <div className={card} data-testid="rejected">
              <div className="flex justify-between items-center flex-wrap gap-2 mb-2"><h3 className="font-semibold">{t.rejectedTitle(out.rejected.length)}</h3>
                <div className="flex gap-2">
                  <button onClick={() => downloadBytes(rowsWorkbook(rejectedRows(out.rejected), 'Rejected', p.lang === 'ar'), `rejected-rows-${taskNo}.xlsx`, XLSX_MIME)} className="border border-slate-200 rounded-md px-3 py-1.5 text-sm font-semibold flex items-center gap-1"><Download size={14} /> {t.downloadRejected}</button>
                  {fixRows.length > 0 && <button onClick={prefill} disabled={busy} data-testid="fix-rejected" className="bg-indigo-600 text-white rounded-md px-3 py-1.5 text-sm font-semibold">{t.retry}</button>}
                </div></div>
              {!r?.dry ? (
                <LearnPanel lang={p.lang} groups={groups} rowsOf={rowsOf} client={client} busy={busy} onTaught={onTaught} />
              ) : (
                <table className="w-full text-sm">
                  <thead><tr className="bg-slate-50 text-slate-500">{t.rejCols.map((c) => <th key={c} className="text-start p-2 font-semibold">{c}</th>)}</tr></thead>
                  <tbody>{out.rejected.slice(0, 50).map((x, i) => (
                    <tr key={i} className="border-t border-slate-100 bg-red-50/40">
                      <td className="p-2">{t.stepName[x.kind]}</td><td className="p-2">{x.row ?? '—'}</td><td className="p-2">{x.name ?? x.sku ?? ''}</td>
                      <td className="p-2" dir="ltr">{x.message}</td><td className="p-2">{suggestFix(x.message, p.lang) ?? '—'}</td>
                    </tr>))}</tbody>
                </table>
              )}
              <div className="text-xs text-slate-500 mt-2">{t.learn}</div>

              {fixing && (
                <div className="mt-3 border-t border-slate-200 pt-3" data-testid="fix-panel">
                  <h4 className="font-semibold text-sm mb-2">{t.fixTitle}</h4>
                  {(filled.cells.size > 0 || skipRows.size > 0) && (
                    <div className="text-xs bg-indigo-50 text-indigo-800 rounded-md px-2 py-1 mb-2 inline-block" data-testid="fix-autofilled">🧠 {t.autoFilled(filled.cells.size, skipRows.size)}</div>
                  )}
                  <div className="overflow-x-auto"><table className="text-sm">
                    <thead><tr className="text-slate-500">{fixFields.map((f) => <th key={f} className="text-start p-1">{f}</th>)}<th /></tr></thead>
                    <tbody>{fixRows.slice(0, fixShown).map((fr) => {
                      const key = `${fr.kind}:${fr.row}`;
                      const skipped = skipRows.has(key);
                      return (
                        <tr key={key} className={skipped ? 'opacity-50' : ''}>{fixFields.map((f) => {
                          const c = fieldColumn(fr.file, f);
                          if (c === undefined) return <td key={f} className="p-1 text-slate-300">—</td>;
                          const v = fixing[key]?.[c] ?? String(fr.file.rows[fr.row][c] ?? '');
                          const auto = filled.cells.has(`${key}:${c}`);
                          return <td key={f} className="p-1"><input aria-label={`${f} ${fr.row + 1}`} disabled={skipped} data-auto={auto || undefined}
                            className={`border rounded px-1 py-0.5 w-36 ${auto ? 'border-emerald-300 bg-emerald-50' : 'border-slate-200'}`} value={v}
                            onChange={(e) => setFixing((prev) => ({ ...prev, [key]: { ...(prev?.[key] ?? {}), [c]: e.target.value } }))} /></td>;
                        })}
                          <td className="p-1"><button type="button" data-testid={`fix-skip-${fr.row}`} className="text-xs border border-slate-200 rounded px-2 py-0.5"
                            onClick={() => setSkipRows((prev) => { const n = new Set(prev); if (n.has(key)) n.delete(key); else n.add(key); return n; })}>
                            {skipped ? `${t.skipped} · ${t.keepRow}` : t.skipRow}</button></td>
                        </tr>
                      );
                    })}</tbody>
                  </table></div>
                  {fixRows.length > fixShown && (
                    <button type="button" onClick={() => setFixShown((n) => n + FIX_PAGE)} data-testid="fix-more"
                      className="mt-2 text-sm border border-slate-200 rounded-md px-3 py-1">{t.more(fixRows.length - fixShown)}</button>
                  )}
                  <div className="flex gap-2 justify-end mt-2">
                    <button onClick={() => setFixing(null)} className="border border-slate-200 px-3 py-1.5 rounded-md text-sm">{t.cancel}</button>
                    <button onClick={() => void uploadFixed()} disabled={busy} className="bg-indigo-600 text-white px-3 py-1.5 rounded-md text-sm font-semibold">{t.fixUpload}</button>
                  </div>
                </div>
              )}
            </div>
          )}

          {out && (
            <div className={card} data-testid="zoho-note">
              <div className="flex justify-between items-center flex-wrap gap-2"><h3 className="font-semibold">{t.noteTitle}</h3><span className={pill('bg-slate-100 text-slate-600')}>{t.sameFormat}</span></div>
              <div className="grid md:grid-cols-2 gap-4 mt-3">
                <div>
                  <label className="text-xs font-bold text-slate-500" htmlFor="note-text">{t.noteText}</label>
                  <textarea id="note-text" dir="rtl" className="w-full h-80 mt-1 bg-amber-50 border border-amber-200 rounded-lg p-3 text-sm leading-7" value={noteText} onChange={(e) => setNoteText(e.target.value)} data-testid="note-text" />
                  <div className="text-xs font-bold text-slate-500 mt-2">{t.attachments}</div>
                  <ul className="text-xs text-slate-600 leading-6">{attachments.map((a) => <li key={a.file.name}>{a.label} {a.file.name}</li>)}</ul>
                </div>
                <div>
                  <div className="text-xs font-bold text-slate-500 flex items-center gap-2">{t.image} <span className={pill('bg-indigo-50 text-indigo-700')}>✨ {t.auto}</span></div>
                  {attachments[0]?.file.mime === 'image/jpeg' && <img alt={t.image} className="mt-1 w-full rounded-lg border border-slate-200" src={`data:image/jpeg;base64,${attachments[0].file.base64}`} data-testid="summary-image" />}
                  <button onClick={() => void writeAi()} disabled={aiBusy} className="mt-2 border border-slate-200 rounded-md px-3 py-1.5 text-sm flex items-center gap-1">
                    {aiBusy ? <Loader2 size={14} className="animate-spin" /> : <Sparkles size={14} />} {aiLine ? t.regen : t.ai}</button>
                  <div className="text-xs text-slate-500 mt-1">{t.aiWhy}</div>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-3 mt-3">
                <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={flag} onChange={(e) => setFlag(e.target.checked)} data-testid="flag" /> {t.flag} <span className="text-slate-500">{t.flagWhy}</span></label>
                {!isValidVatNumber(conn.task.vat) && isValidVatNumber(conn.platformVat) && (
                  <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={copyVat} onChange={(e) => setCopyVat(e.target.checked)} /> {t.copyVat}</label>
                )}
                <span className="flex-1" />
                <button onClick={() => void navigator.clipboard.writeText(noteText)} className="border border-slate-200 px-3 py-2 rounded-lg text-sm">{t.copy}</button>
                <button onClick={() => void post()} disabled={busy || posted || r?.dry} data-testid="post-note" className="bg-indigo-600 disabled:opacity-60 text-white font-semibold px-4 py-2 rounded-lg">{r?.dry ? t.dryNoPost : posted ? t.posted : t.post}</button>
              </div>
              <div className="text-xs text-slate-500 mt-1">{t.noteWhy}</div>
            </div>
          )}

          <div className="flex justify-between">
            <button onClick={() => setTab('b')} disabled={busy} className="border border-slate-200 bg-white px-4 py-2 rounded-lg flex items-center gap-2"><BackArrow size={16} /> {t.back}</button>
          </div>
        </div>
      )}
    </div>
  );
};

const Kpi: React.FC<{ n: React.ReactNode; l: string; tone?: string }> = ({ n, l, tone = 'text-slate-900' }) => (
  <div className="bg-white rounded-xl border border-slate-200 p-3"><div className={`text-2xl font-bold ${tone}`}>{n}</div><div className="text-xs text-slate-500">{l}</div></div>
);

export default UploadStep;
