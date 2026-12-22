/**
 * Auto Import, phase 1 — the merchant's account first (extension only).
 *
 * The open Zoho task → its login link (from the task's notes, or one the user
 * pastes) → the account is READ: branches, VAT number, products, categories.
 * Nothing changes in the account here. A new link is made on the admin site and
 * noted on the task only when the user asks (as phase 5 always did).
 *
 * The branches decide phase 2: every quantity column belongs to one branch, and
 * the prices are the same in every branch unless the user turns it off.
 * Without the extension (the website), the tool starts from the file, one branch.
 */
import React, { useEffect, useState } from 'react';
import { RefreshCw, CheckCircle2, Loader2, Circle, XCircle, Trash2, Plus } from 'lucide-react';
import type { LogEntry } from '../types';
import { isExtension, zohoTaskTabs, setPlatformClientId, type ZohoTaskTab } from '../services/rewaa/chromeBridge';
import { connectAccount, NeedClientId, type Conn, type ConnStep, type Dot } from '../services/rewaa/connect';
import { isValidVatNumber } from '../utils/core/tax';
import type { BranchSetup } from '../utils/core/branches';

interface Props {
  lang: 'ar' | 'en';
  addLog: (msg: string, type?: LogEntry['type']) => void;
  conn: Conn | null;
  onConn: (c: Conn) => void;
  setup: BranchSetup | null;
  onSetup: (s: BranchSetup) => void;
  /** A file is loaded: "next" opens phase 2. */
  hasFile: boolean;
  onNext: () => void;
}

const T = {
  ar: {
    title: 'حساب التاجر', sub: 'ابدأ من الحساب: الأداة تعرف فروعه وضريبته ومنتجاته قبل ما تقرأ الملف.',
    task: 'تاسك Zoho', refresh: 'تحديث', noTasks: 'ما لقيت تاسك مفتوح في Zoho — افتح صفحة التاسك (AccountSetup DataUpload) ثم اضغط تحديث.',
    link: 'رابط الدخول (Magic link) — اختياري', linkHint: 'لو تركته فاضي ناخذ الرابط من ملاحظات التاسك. الرابط كلمة سر: ما ينحفظ ولا يظهر في السجل. ما فيه دخول بكلمة مرور.',
    connect: 'جيب بيانات الحساب', reconnect: 'أعد القراءة', readOnly: 'قراءة فقط — ما يتغيّر شي في الحساب',
    makeLink: 'أنشئ رابط دخول وسجّله في التاسك',
    steps: { task: 'التاسك', link: 'رابط الدخول', login: 'تسجيل الدخول', settings: 'الفروع والضريبة', products: 'المنتجات الموجودة' } as Record<ConnStep, string>,
    clientId: 'معرّف تسجيل الدخول للمنصة (Client ID)', save: 'حفظ',
    noLink: { 'other-email': 'الرابط اللي في الملاحظات لحساب ثاني.', expired: 'الرابط منتهي أو باقي عليه أقل من 30 دقيقة.', 'capital-email': 'إيميل الرابط فيه حروف كبيرة — المنصة ما تقبله.', none: 'ما فيه رابط دخول في ملاحظات التاسك.' },
    noLinkHelp: 'الصق رابط الدخول فوق، أو أنشئ رابط جديد.',
    ready: '✓ بيانات الحساب جاهزة',
    kBranches: 'فروع', kVat: 'الرقم الضريبي', kVatNone: 'ما فيه رقم ضريبي — تختار الضريبة في المرحلة 3', kProducts: 'منتج موجود في الحساب', kCats: 'تصنيف موجود',
    branches: 'الفروع', fromAccount: 'من الحساب', main: 'رئيسي', remove: 'حذف', add: 'إضافة', addPh: 'أضف فرع يدوياً (كود الفرع)',
    prices: 'الأسعار والكميات', same: 'نفس الأسعار لكل الفروع',
    sameOn: 'سعر البيع، سعر الجملة، سعر الشراء والضريبة نفسها في كل الفروع. مفعّل تلقائياً — تقدر تطفيه.',
    sameOff: 'كل فرع له سعره: في المرحلة 2 تربط سعر البيع لكل فرع. الفرع اللي ما له عمود ياخذ سعر الفرع الرئيسي.',
    rules: ['💰 التكلفة: دايماً وحدة لكل الفروع.', '📦 الكمية: دايماً لكل فرع لحاله — في المرحلة 2 تختار كل عمود كمية لأي فرع.'],
    oneBranch: 'فرع واحد — الملفات تنبني مثل العادة.',
    next: 'التالي: ربط الأعمدة', uploadFile: 'الحين ارفع ملف المنتجات من الأعلى.',
    web: 'الربط بالحساب يشتغل من إضافة Chrome (Rewaa Helper) بس. هنا ابدأ بالملف مباشرة — فرع واحد، وبدون فحص المنتجات الموجودة.',
    noAccount: 'ما عندك حساب؟ ارفع الملف من الأعلى وابدأ بدونه — فرع واحد، وبدون فحص المنتجات الموجودة.',
  },
  en: {
    title: 'Merchant account', sub: 'Start from the account: the tool knows its branches, tax and products before it reads the file.',
    task: 'Zoho task', refresh: 'Refresh', noTasks: 'No Zoho task is open — open the task page (AccountSetup DataUpload), then refresh.',
    link: 'Login link (magic link) — optional', linkHint: 'Left empty, the link comes from the task notes. The link is a password: never saved or logged. No password login.',
    connect: 'Read the account', reconnect: 'Read again', readOnly: 'Read only — nothing changes in the account',
    makeLink: 'Make a login link and note it on the task',
    steps: { task: 'Task', link: 'Login link', login: 'Login', settings: 'Branches and tax', products: 'Existing products' } as Record<ConnStep, string>,
    clientId: 'Platform login client id', save: 'Save',
    noLink: { 'other-email': 'The link in the notes is for another account.', expired: 'The link expired or has under 30 minutes left.', 'capital-email': 'The link email has capital letters — the platform refuses it.', none: 'No login link in the task notes.' },
    noLinkHelp: 'Paste a login link above, or make a new one.',
    ready: '✓ Account data ready',
    kBranches: 'branches', kVat: 'VAT number', kVatNone: 'No VAT number — you pick the tax in phase 3', kProducts: 'products in the account', kCats: 'categories',
    branches: 'Branches', fromAccount: 'from the account', main: 'main', remove: 'Remove', add: 'Add', addPh: 'Add a branch by hand (branch code)',
    prices: 'Prices and quantities', same: 'Same prices in every branch',
    sameOn: 'Retail, wholesale and buy price and tax are the same in every branch. On by default — you can turn it off.',
    sameOff: 'Each branch has its prices: in phase 2 you map a retail price per branch. A branch with no column takes the main branch price.',
    rules: ['💰 Cost: always one for every branch.', '📦 Quantity: always per branch — in phase 2 you pick each quantity column’s branch.'],
    oneBranch: 'One branch — the files are built as usual.',
    next: 'Next: map the columns', uploadFile: 'Now upload the product file above.',
    web: 'The account connects from the Chrome extension (Rewaa Helper) only. Here, start from the file — one branch, no check of existing products.',
    noAccount: 'No account? Upload the file above and start without it — one branch, no check of existing products.',
  },
};

const DOT: Record<Dot, React.ReactNode> = {
  wait: <Circle size={16} className="text-slate-300" />,
  run: <Loader2 size={16} className="text-indigo-600 animate-spin" />,
  done: <CheckCircle2 size={16} className="text-emerald-600" />,
  error: <XCircle size={16} className="text-red-600" />,
};
const card = 'bg-white rounded-xl border border-slate-200 p-4';
const fmt = (n: number) => n.toLocaleString('en-US');

const AccountStep: React.FC<Props> = (p) => {
  const t = T[p.lang];
  const ext = isExtension();
  const [tasks, setTasks] = useState<ZohoTaskTab[]>([]);
  const [taskTab, setTaskTab] = useState<number | null>(null);
  const [link, setLink] = useState('');
  const [dots, setDots] = useState<Record<ConnStep, Dot>>({ task: 'wait', link: 'wait', login: 'wait', settings: 'wait', products: 'wait' });
  const [err, setErr] = useState('');
  const [canMake, setCanMake] = useState(false);
  const [needClientId, setNeedClientId] = useState(false);
  const [clientId, setClientId] = useState('');
  const [busy, setBusy] = useState(false);
  const [newCode, setNewCode] = useState('');

  const loadTasks = async () => {
    try {
      const list = await zohoTaskTabs();
      setTasks(list);
      if (list.length && (taskTab === null || !list.some((x) => x.tabId === taskTab))) setTaskTab(list[0].tabId);
    } catch (e) { p.addLog(`Zoho: ${(e as Error).message}`, 'error'); }
  };
  // Load the task list once when the extension is there; switching tabs reloads it itself.
  useEffect(() => { if (ext) void loadTasks(); }, [ext]); // eslint-disable-line react-hooks/exhaustive-deps

  /** `make`: no link anywhere — make one on the admin site and note it on the task (the user asked). */
  const connect = async (make = false) => {
    const tab = tasks.find((x) => x.tabId === taskTab);
    if (!tab) return;
    setErr(''); setCanMake(false); setNeedClientId(false); setBusy(true);
    const d: Record<ConnStep, Dot> = { task: 'wait', link: 'wait', login: 'wait', settings: 'wait', products: 'wait' };
    setDots({ ...d });
    try {
      const c = await connectAccount(tab, {
        dry: !make, link: link.trim() || undefined,
        text: {
          noEmail: p.lang === 'ar' ? 'التاسك ما فيه Super admin email' : 'The task has no Super admin email',
          noLink: (pr) => `${t.noLink[pr]} ${t.noLinkHelp}`,
        },
        onStep: (k, v) => { d[k] = v; setDots({ ...d }); },
      });
      setLink('');
      p.onConn(c);
      p.addLog(`${c.task.name}: ${c.branches.length} branch(es), ${fmt(c.variants.length)} products in the account`, 'info');
    } catch (e) {
      if (e instanceof NeedClientId) { setNeedClientId(true); setErr(t.clientId); return; }
      const msg = (e as Error).message;
      setErr(msg === 'email-mismatch' ? (p.lang === 'ar' ? 'إيميل الرابط غير إيميل التاسك — ما نكمل.' : 'The link email is not the task email — stopped.') : msg);
      // The link step failed: offer to make one (an action the user takes, not a read).
      setCanMake(d.link === 'error' && !make);
      p.addLog(`Connect: ${msg}`, 'error');
    } finally { setBusy(false); }
  };

  const s = p.setup;
  const setCodes = (codes: string[]) => s && p.onSetup({ ...s, codes });

  if (!ext) {
    return (
      <div className={`${card} text-sm text-slate-600`} data-testid="account-web">
        <h3 className="font-semibold text-slate-800 mb-1">{t.title}</h3>
        {t.web}
      </div>
    );
  }

  const c = p.conn;
  const vat = c ? (isValidVatNumber(c.task.vat) ? c.task.vat : isValidVatNumber(c.platformVat) ? c.platformVat : '') : '';
  return (
    <div className="space-y-4" data-testid="account-step">
      <div className="text-sm text-slate-500">{t.sub}</div>
      <div className="grid md:grid-cols-2 gap-4">
        <div className={card}>
          <div className="flex justify-between items-center mb-2">
            <h3 className="font-semibold">{t.task}</h3>
            <button onClick={() => void loadTasks()} disabled={busy} className="text-sm border border-slate-200 rounded-md px-2 py-1 flex items-center gap-1"><RefreshCw size={14} /> {t.refresh}</button>
          </div>
          {tasks.length === 0 ? <div className="text-sm text-slate-500">{t.noTasks}</div> : (
            tasks.length > 1
              ? <select aria-label={t.task} className="border border-slate-200 rounded-md px-2 py-1 text-sm w-full" value={taskTab ?? ''} onChange={(e) => setTaskTab(Number(e.target.value))} data-testid="account-task">
                {tasks.map((x) => <option key={x.tabId} value={x.tabId}>{x.title || x.recordId}</option>)}
              </select>
              : <div className="text-sm font-semibold" data-testid="account-task">{c?.task.name || tasks[0].title || tasks[0].recordId}</div>
          )}
          <label className="block text-sm font-semibold mt-4 mb-1" htmlFor="account-link">{t.link}</label>
          {/* A password field: the link is a credential, not shown on screen. */}
          <input id="account-link" type="password" autoComplete="off" spellCheck={false} dir="ltr" value={link} onChange={(e) => setLink(e.target.value)}
            className="border border-slate-200 rounded-md px-2 py-1.5 text-sm w-full" data-testid="account-link" placeholder="https://platform.rewaatech.com/magic-link-login?code=…" />
          <div className="text-xs text-slate-500 mt-1">{t.linkHint}</div>
          <div className="flex items-center justify-between gap-2 mt-4 flex-wrap">
            <button onClick={() => void connect()} disabled={busy || !taskTab} data-testid="account-connect" className="bg-indigo-600 disabled:opacity-50 text-white text-sm font-semibold px-4 py-2 rounded-lg">{c ? t.reconnect : t.connect}</button>
            <span className="text-xs text-slate-500">{t.readOnly}</span>
          </div>
        </div>
        <div className={card}>
          {(Object.keys(t.steps) as ConnStep[]).map((k) => (
            <div key={k} className="flex items-center gap-3 py-1.5 border-b border-dashed border-slate-200 last:border-0 text-sm" data-testid={`account-${k}`} data-state={dots[k]}>
              {DOT[dots[k]]}<span className="font-semibold">{t.steps[k]}</span>
            </div>
          ))}
          {err && <div role="alert" className="mt-2 bg-red-50 border border-red-200 rounded-lg p-2 text-sm text-red-800" data-testid="account-error">{err}</div>}
          {canMake && <button onClick={() => void connect(true)} disabled={busy} className="mt-2 border border-indigo-300 text-indigo-700 bg-white text-sm font-semibold px-3 py-1.5 rounded-lg" data-testid="account-make-link">{t.makeLink}</button>}
          {needClientId && (
            <div className="mt-2 flex gap-2">
              <input aria-label={t.clientId} dir="ltr" className="border border-slate-200 rounded-md px-2 py-1 text-sm flex-1" value={clientId} onChange={(e) => setClientId(e.target.value)} />
              <button onClick={() => void setPlatformClientId(clientId).then(() => connect()).catch((e: Error) => setErr(e.message))} disabled={!clientId.trim()} className="bg-indigo-600 text-white text-sm px-3 rounded-md disabled:opacity-50">{t.save}</button>
            </div>
          )}
          {!c && <div className="text-xs text-slate-500 mt-3">{t.noAccount}</div>}
        </div>
      </div>

      {c && s && (
        <>
          <div role="status" className="flex items-center gap-2 text-sm font-semibold text-emerald-700" data-testid="account-ready">{t.ready} — {c.task.accountName || c.task.name}</div>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            <div className={card}><div className="text-xl font-bold" data-testid="account-k-branches">{Math.max(1, s.codes.length)}</div><div className="text-xs text-slate-500">{t.kBranches}</div></div>
            <div className={card}><div className="text-base font-bold" dir="ltr" style={{ textAlign: p.lang === 'ar' ? 'right' : 'left' }}>{vat || '—'}</div><div className="text-xs text-slate-500">{vat ? t.kVat : t.kVatNone}</div></div>
            <div className={card}><div className="text-xl font-bold">{fmt(c.variants.length)}</div><div className="text-xs text-slate-500">{t.kProducts}</div></div>
            <div className={card}><div className="text-xl font-bold">{c.categories === null ? '—' : fmt(c.categories)}</div><div className="text-xs text-slate-500">{t.kCats}</div></div>
          </div>
          <div className="grid md:grid-cols-2 gap-4">
            <div className={card} data-testid="account-branches">
              <div className="flex justify-between items-center mb-2"><h3 className="font-semibold">{t.branches}</h3><span className="text-xs text-slate-500">{t.fromAccount}</span></div>
              {s.codes.map((code, i) => {
                const name = c.branchNames[c.branches.indexOf(code)] ?? code;
                return (
                <div key={code} className="flex justify-between items-center border border-slate-200 bg-slate-50 rounded-lg px-3 py-2 mb-1.5 text-sm" data-testid={`account-branch-${i}`}>
                  <span className="font-semibold">{name}{i === 0 && <span className="ms-2 text-[11px] bg-indigo-50 text-indigo-700 rounded-full px-2">{t.main}</span>}</span>
                  <span className="flex items-center gap-3">
                    {/* The code is what the template's columns are named after; shown when it is not the name. */}
                    {name !== code && <span className="text-xs text-slate-500" dir="ltr">{code}</span>}
                    {i > 0 && <button aria-label={`${t.remove} ${code}`} onClick={() => setCodes(s.codes.filter((x) => x !== code))} className="text-slate-400 hover:text-red-600"><Trash2 size={14} /></button>}
                  </span>
                </div>
                );
              })}
              <div className="flex gap-2 mt-2">
                <input aria-label={t.addPh} placeholder={t.addPh} dir="ltr" value={newCode} onChange={(e) => setNewCode(e.target.value)}
                  className="border border-slate-200 rounded-md px-2 py-1 text-sm flex-1" data-testid="account-branch-new" />
                <button disabled={!newCode.trim() || s.codes.some((x) => x.toLowerCase() === newCode.trim().toLowerCase())}
                  onClick={() => { setCodes([...s.codes, newCode.trim()]); setNewCode(''); }} className="border border-slate-200 rounded-md px-3 text-sm flex items-center gap-1 disabled:opacity-50" data-testid="account-branch-add"><Plus size={14} /> {t.add}</button>
              </div>
            </div>
            <div className={card}>
              <h3 className="font-semibold mb-2">{t.prices}</h3>
              {s.codes.length > 1 ? (
                <label className={`flex gap-3 items-start rounded-lg border p-3 cursor-pointer ${s.samePrices ? 'bg-blue-50 border-blue-200' : 'bg-white border-slate-200'}`}>
                  <input type="checkbox" className="mt-1" checked={s.samePrices} onChange={(e) => p.onSetup({ ...s, samePrices: e.target.checked })} data-testid="account-same-prices" />
                  <span><b>{t.same}</b><span className="block text-xs text-slate-600 mt-0.5">{s.samePrices ? t.sameOn : t.sameOff}</span></span>
                </label>
              ) : <div className="text-sm text-slate-500">{t.oneBranch}</div>}
              <div className="text-xs bg-slate-50 rounded-lg p-2 mt-3 space-y-1 text-slate-700">{t.rules.map((x) => <div key={x}>{x}</div>)}</div>
              <div className="mt-3">
                {p.hasFile
                  ? <button onClick={p.onNext} className="bg-indigo-600 text-white text-sm font-semibold px-4 py-2 rounded-lg" data-testid="account-next">{t.next}</button>
                  : <div className="text-sm font-semibold text-indigo-700" data-testid="account-upload-file">⬆ {t.uploadFile}</div>}
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  );
};

export default AccountStep;
