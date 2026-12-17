/**
 * Phase 7 — "What the tool learned": the rules (learned and built-in), the
 * messages waiting for a rule, the column names, the rejection rate per
 * upload, and export / import of the rules to share with the team.
 */
import React, { useRef, useState } from 'react';
import { Download, Upload } from 'lucide-react';
import type { LogEntry } from '../types';
import {
  teach, setRule, removeRule, setBuiltin, dismissInbox, removeAlias, exportRules, importRules, rejectionRates, maxFromMessage, fieldFromMessage,
  type FixType, type LearnedRule,
} from '../utils/core/learning';
import { BUILTIN_RULES } from '../utils/core/upload';
import { FIELD_LABELS, fieldLabel, type TargetField } from '../utils/core/mapping';
import { useLearning, updateLearning } from '../services/learningStore';
import { downloadBytes } from '../services/download';
import { arPlural, arRows, enCount } from '../utils/core/plural';

interface Props {
  language?: string;
  addLog: (msg: string, type?: LogEntry['type']) => void;
}

const T = {
  ar: {
    title: 'ما تعلّمته الأداة', sub: 'كل رسالة رفض من المنصة تصير قاعدة: الأداة تصلحها قبل الرفع في الملفات الجاية.',
    kRules: (b: number, l: number) => `قاعدة (${b} جاهزة · ${l} متعلَّمة)`, kFixed: 'صف انصلح بالقواعد المتعلَّمة', kInbox: 'رسائل جديدة تنتظرك', kRate: 'نسبة الرفض لكل رفعة',
    tabs: { all: 'الكل', learned: 'متعلَّمة', builtin: 'جاهزة', inbox: 'جديدة بدون قاعدة', columns: 'أسماء الأعمدة' },
    cols: ['رسالة المنصة', 'الإصلاح', 'المصدر', 'ظهرت', 'آخر مرة', 'مفعّلة', ''],
    learned: 'متعلَّمة', builtin: 'جاهزة', oneClient: 'عميل واحد', allClients: 'كل العملاء',
    seen: (u: number, r: number) => `${arPlural(u, { zero: 'ولا رفعة', one: 'رفعة واحدة', two: 'رفعتين', few: '{n} رفعات', many: '{n} رفعة' })} · ${arRows(r)}`, del: 'حذف', toAll: 'لكل العملاء',
    fix: { replace: 'استبدال', clear: 'مسح الخانة', truncate: 'قصّ النص', number: 'تنظيف الرقم', skip: 'تخطّي الصف', ask: 'اسألني كل مرة' } as Record<FixType, string>,
    noRules: 'ما فيه قواعد متعلَّمة بعد — تنضاف لما تعلّم الأداة رسالة رفض جديدة بعد الرفع.',
    inboxCols: ['رسالة المنصة', 'صفوف', 'رفعات', 'آخر مرة', ''], teach: 'علّم الأداة', dismiss: 'تجاهل', noInbox: 'ما فيه رسائل جديدة ✓',
    field: 'العمود', wholeRow: '— الصف كامل —', how: 'الحل', explain: 'الشرح', save: 'احفظ القاعدة', cancel: 'إلغاء',
    from: 'القيمة المرفوضة', to: 'القيمة الصحيحة', addPair: '+ قيمة', maxLen: 'أقصى طول',
    aliasCols: ['اسم العمود في ملف العميل', 'صار', 'مرات', 'آخر مرة', ''], noAliases: 'لما تصحّح ربط عمود في "فهم الملف" الأداة تتذكره هنا.',
    store: 'وين ينحفظ التعلّم؟', s1: 'داخل الإضافة على هذا الجهاز — ما يروح أي سيرفر.',
    s2: 'ينحفظ نص رسالة المنصة والإصلاح بس — ما ينحفظ اسم العميل ولا منتجاته ولا أسعاره (القيم المرفوضة تنحفظ كبصمة مشفّرة).',
    s3: 'شارك القواعد مع الفريق بملف:', exp: 'تصدير', imp: 'استيراد',
    imported: (a: number, u: number, c: number) => `انضافت ${a} قاعدة، تحدّثت ${u}، و${c} اسم عمود`, badFile: 'الملف مو ملف قواعد Rewaa Helper',
    noStats: 'ما فيه رفعات مسجّلة بعد',
  },
  en: {
    title: 'What the tool learned', sub: 'Every platform rejection becomes a rule: the tool fixes it before the upload in the next files.',
    kRules: (b: number, l: number) => `rules (${b} built-in · ${l} learned)`, kFixed: 'rows fixed by learned rules', kInbox: 'new messages waiting', kRate: 'Rejection rate per upload',
    tabs: { all: 'All', learned: 'Learned', builtin: 'Built-in', inbox: 'New, no rule', columns: 'Column names' },
    cols: ['Platform message', 'Fix', 'Source', 'Seen', 'Last', 'On', ''],
    learned: 'learned', builtin: 'built-in', oneClient: 'one client', allClients: 'all clients',
    seen: (u: number, r: number) => `${enCount(u, 'upload')} · ${enCount(r, 'row')}`, del: 'Delete', toAll: 'for all clients',
    fix: { replace: 'replace', clear: 'clear the cell', truncate: 'shorten', number: 'clean the number', skip: 'skip the row', ask: 'ask me each time' } as Record<FixType, string>,
    noRules: 'No learned rules yet — they are added when you teach the tool a new rejection after an upload.',
    inboxCols: ['Platform message', 'Rows', 'Uploads', 'Last', ''], teach: 'Teach the tool', dismiss: 'Dismiss', noInbox: 'No new messages ✓',
    field: 'Column', wholeRow: '— whole row —', how: 'Fix', explain: 'Explanation', save: 'Save the rule', cancel: 'Cancel',
    from: 'Rejected value', to: 'Right value', addPair: '+ value', maxLen: 'Longest',
    aliasCols: ['Column name in the client file', 'Became', 'Times', 'Last', ''], noAliases: 'When you correct a column in "Understand the file", the tool remembers it here.',
    store: 'Where is it kept?', s1: 'In the extension on this device — nothing is sent to a server.',
    s2: 'Only the platform message and the fix are kept — no client names, products or prices (rejected values are kept as hashes).',
    s3: 'Share the rules with the team as a file:', exp: 'Export', imp: 'Import',
    imported: (a: number, u: number, c: number) => `${a} rules added, ${u} updated, ${c} column names`, badFile: 'Not a Rewaa Helper rules file',
    noStats: 'No uploads recorded yet',
  },
};

type Tab = 'all' | 'learned' | 'builtin' | 'inbox' | 'columns';
const FIXES: FixType[] = ['replace', 'clear', 'truncate', 'number', 'skip', 'ask'];
const FIELDS = Object.keys(FIELD_LABELS) as TargetField[];
const card = 'bg-white rounded-xl border border-slate-200 p-4';
const pill = (tone: string) => `px-2 py-0.5 rounded-full text-xs font-semibold whitespace-nowrap ${tone}`;

const Toggle: React.FC<{ on: boolean; onChange: (on: boolean) => void; id: string }> = ({ on, onChange, id }) => (
  <button type="button" role="switch" aria-checked={on} data-testid={id} onClick={() => onChange(!on)}
    className={`relative inline-block w-9 h-5 rounded-full transition ${on ? 'bg-emerald-600' : 'bg-slate-300'}`}>
    <span className={`absolute top-0.5 w-4 h-4 rounded-full bg-white transition-all ${on ? 'start-0.5' : 'start-[18px]'}`} />
  </button>
);

const LearningTab: React.FC<Props> = ({ language = 'en', addLog }) => {
  const lang: 'ar' | 'en' = language === 'ar' ? 'ar' : 'en';
  const t = T[lang];
  const store = useLearning();
  const [tab, setTab] = useState<Tab>('all');
  const [teaching, setTeaching] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const off = new Set(store.builtinOff);
  const rates = rejectionRates(store).slice(-12);
  const maxRate = Math.max(...rates, 0.0001);
  const fixedRows = store.rules.reduce((n, r) => n + r.fixed, 0);
  const pct = (x: number) => `${(x * 100).toFixed(1)}%`;

  const describe = (r: LearnedRule) => {
    const f = r.field ? fieldLabel(r.field as TargetField, lang) : '';
    if (r.fix === 'replace') return `${f}: ${Object.entries(r.map ?? {}).slice(0, 4).map(([a, b]) => `${a} ← ${b}`).join(' · ')}`;
    return `${t.fix[r.fix]}${r.fix === 'truncate' && r.max ? ` (${r.max})` : ''}${f ? ` · ${f}` : ''}`;
  };

  const doExport = () => {
    const json = exportRules(store);
    downloadBytes(new Blob([json], { type: 'application/json' }), `rewaa-helper-rules-${new Date().toISOString().slice(0, 10)}.json`, 'application/json');
  };
  const doImport = async (file: File) => {
    try {
      const res = importRules(store, await file.text());
      updateLearning(() => res.store);
      addLog(t.imported(res.added, res.updated, res.aliases), 'success');
    } catch {
      addLog(t.badFile, 'error');
    }
  };

  const showLearned = tab === 'all' || tab === 'learned';
  const showBuiltin = tab === 'all' || tab === 'builtin';

  return (
    <div className="space-y-4" data-testid="learning-page" dir={lang === 'ar' ? 'rtl' : 'ltr'}>
      <div>
        <h2 className="text-lg font-bold">🧠 {t.title}</h2>
        <div className="text-sm text-slate-500">{t.sub}</div>
      </div>

      <div className="grid grid-cols-2 md:grid-cols-4 gap-3" data-testid="learning-kpis">
        <div className={card}><div className="text-2xl font-bold">{BUILTIN_RULES.length + store.rules.length}</div><div className="text-xs text-slate-500">{t.kRules(BUILTIN_RULES.length, store.rules.length)}</div></div>
        <div className={card}><div className="text-2xl font-bold">{fixedRows.toLocaleString('en-US')}</div><div className="text-xs text-slate-500">{t.kFixed}</div></div>
        <div className={card}><div className={`text-2xl font-bold ${store.inbox.length ? 'text-amber-700' : ''}`}>{store.inbox.length}</div><div className="text-xs text-slate-500">{t.kInbox}</div></div>
        <div className={card} data-testid="learning-rate">
          <div className="text-xs text-slate-500 mb-1">{t.kRate}</div>
          {rates.length ? (
            <>
              <div className="flex items-end gap-1 h-12">{rates.map((r, i) => <i key={i} title={pct(r)} className="block w-4 rounded-t bg-indigo-500" style={{ height: `${Math.max(3, (r / maxRate) * 48)}px` }} />)}</div>
              <div className="text-xs text-slate-500 mt-1" dir="ltr">{pct(rates[0])} → {pct(rates[rates.length - 1])}</div>
            </>
          ) : <div className="text-xs text-slate-400">{t.noStats}</div>}
        </div>
      </div>

      <div className={card}>
        <div className="flex gap-2 flex-wrap mb-3">{(Object.keys(t.tabs) as Tab[]).map((k) => (
          <button key={k} onClick={() => setTab(k)} data-testid={`learning-tab-${k}`}
            className={`px-3 py-1.5 rounded-full text-sm border ${tab === k ? 'bg-slate-800 text-white border-slate-800' : 'bg-white border-slate-200'}`}>
            {t.tabs[k]}{k === 'inbox' && store.inbox.length ? ` (${store.inbox.length})` : ''}</button>
        ))}</div>

        {(showLearned || showBuiltin) && (
          <table className="w-full text-sm" data-testid="learning-rules">
            <thead><tr className="bg-slate-50 text-slate-500">{t.cols.map((c, i) => <th key={i} className="text-start p-2 font-semibold">{c}</th>)}</tr></thead>
            <tbody>
              {showLearned && store.rules.map((r) => (
                <tr key={r.id} className="border-t border-slate-100" data-testid={`rule-${r.id}`}>
                  <td className="p-2"><code dir="ltr" className="bg-slate-50 border border-slate-200 rounded px-1.5 py-0.5 text-xs">{r.sample}</code>
                    {r.explain && r.explain !== r.sample && <div className="text-xs text-slate-500 mt-0.5">{r.explain}</div>}</td>
                  <td className="p-2">{describe(r)}</td>
                  <td className="p-2"><span className={pill('bg-indigo-50 text-indigo-700')}>{t.learned}</span>{' '}
                    {r.scope !== 'all' && <span className={pill('bg-sky-50 text-sky-700')}>{t.oneClient}</span>}</td>
                  <td className="p-2 whitespace-nowrap">{t.seen(r.uploads, r.rows)}</td>
                  <td className="p-2 whitespace-nowrap">{r.last.slice(0, 10)}</td>
                  <td className="p-2"><Toggle id={`rule-toggle-${r.id}`} on={r.enabled} onChange={(on) => updateLearning((s) => setRule(s, r.id, { enabled: on }))} /></td>
                  <td className="p-2 whitespace-nowrap">
                    {r.scope !== 'all' && <button onClick={() => updateLearning((s) => setRule(s, r.id, { scope: 'all' }))} className="border border-slate-200 rounded px-2 py-0.5 text-xs me-1">{t.toAll}</button>}
                    <button onClick={() => updateLearning((s) => removeRule(s, r.id))} data-testid={`rule-delete-${r.id}`} className="border border-red-200 text-red-700 rounded px-2 py-0.5 text-xs">{t.del}</button>
                  </td>
                </tr>
              ))}
              {showLearned && tab === 'learned' && !store.rules.length && <tr><td colSpan={7} className="p-3 text-slate-500">{t.noRules}</td></tr>}
              {showBuiltin && BUILTIN_RULES.map((b) => (
                <tr key={b.id} className="border-t border-slate-100" data-testid={`builtin-${b.id}`}>
                  <td className="p-2"><code dir="ltr" className="bg-slate-50 border border-slate-200 rounded px-1.5 py-0.5 text-xs">{b.id}</code></td>
                  <td className="p-2">{b[lang]}</td>
                  <td className="p-2"><span className={pill('bg-slate-100 text-slate-600')}>{t.builtin}</span></td>
                  <td className="p-2">—</td><td className="p-2">—</td>
                  <td className="p-2"><Toggle id={`builtin-toggle-${b.id}`} on={!off.has(b.id)} onChange={(on) => updateLearning((s) => setBuiltin(s, b.id, on))} /></td>
                  <td />
                </tr>
              ))}
            </tbody>
          </table>
        )}

        {tab === 'inbox' && (
          <div data-testid="learning-inbox">
            {!store.inbox.length ? <div className="p-3 text-emerald-700 font-semibold">{t.noInbox}</div> : (
              <table className="w-full text-sm">
                <thead><tr className="bg-slate-50 text-slate-500">{t.inboxCols.map((c, i) => <th key={i} className="text-start p-2 font-semibold">{c}</th>)}</tr></thead>
                <tbody>{store.inbox.map((it, i) => (
                  <React.Fragment key={it.key}>
                    <tr className="border-t border-slate-100 bg-red-50/40">
                      <td className="p-2"><code dir="ltr" className="bg-white border border-slate-200 rounded px-1.5 py-0.5 text-xs">{it.sample}</code></td>
                      <td className="p-2">{it.rows}</td><td className="p-2">{it.uploads}</td><td className="p-2">{it.last.slice(0, 10)}</td>
                      <td className="p-2 whitespace-nowrap">
                        <button onClick={() => setTeaching(teaching === it.key ? null : it.key)} data-testid={`inbox-teach-${i}`} className="bg-indigo-600 text-white rounded-md px-2.5 py-1 text-xs font-semibold me-1">{t.teach}</button>
                        <button onClick={() => updateLearning((s) => dismissInbox(s, it.key))} className="border border-slate-200 rounded-md px-2.5 py-1 text-xs">{t.dismiss}</button>
                      </td>
                    </tr>
                    {teaching === it.key && (
                      <tr><td colSpan={5} className="p-2"><InboxTeach lang={lang} sample={it.sample} onCancel={() => setTeaching(null)}
                        onSave={(rule) => { updateLearning((s) => teach(s, { ...rule, key: it.key, sample: it.sample, scope: 'all', rows: it.rows })); setTeaching(null); }} /></td></tr>
                    )}
                  </React.Fragment>
                ))}</tbody>
              </table>
            )}
          </div>
        )}

        {tab === 'columns' && (
          <div data-testid="learning-aliases">
            {!Object.keys(store.aliases).length ? <div className="p-3 text-slate-500">{t.noAliases}</div> : (
              <table className="w-full text-sm">
                <thead><tr className="bg-slate-50 text-slate-500">{t.aliasCols.map((c, i) => <th key={i} className="text-start p-2 font-semibold">{c}</th>)}</tr></thead>
                <tbody>{Object.entries(store.aliases).map(([k, a]) => (
                  <tr key={k} className="border-t border-slate-100">
                    <td className="p-2">{a.header}</td><td className="p-2">{fieldLabel(a.field as TargetField, lang)}</td><td className="p-2">{a.count}</td><td className="p-2">{a.last.slice(0, 10)}</td>
                    <td className="p-2"><button onClick={() => updateLearning((s) => removeAlias(s, k))} data-testid={`alias-delete-${a.field}`} className="border border-red-200 text-red-700 rounded px-2 py-0.5 text-xs">{t.del}</button></td>
                  </tr>
                ))}</tbody>
              </table>
            )}
          </div>
        )}
      </div>

      <div className={card}>
        <h3 className="font-semibold mb-2">{t.store}</h3>
        <ul className="text-sm space-y-1.5 text-slate-700">
          <li>✓ {t.s1}</li>
          <li>✓ {t.s2}</li>
          <li className="flex items-center gap-2 flex-wrap">⇅ {t.s3}
            <button onClick={doExport} data-testid="learning-export" className="border border-slate-200 rounded-md px-3 py-1 text-sm flex items-center gap-1"><Download size={14} /> {t.exp}</button>
            <button onClick={() => fileRef.current?.click()} className="border border-slate-200 rounded-md px-3 py-1 text-sm flex items-center gap-1"><Upload size={14} /> {t.imp}</button>
            <input ref={fileRef} type="file" accept=".json,application/json" className="hidden" data-testid="learning-import"
              onChange={(e) => { const f = e.target.files?.[0]; if (f) void doImport(f); e.target.value = ''; }} />
          </li>
        </ul>
      </div>
    </div>
  );
};

/** Teaching a message from the inbox — no rows at hand, so the user picks the column and types the values. */
const InboxTeach: React.FC<{
  lang: 'ar' | 'en'; sample: string; onCancel: () => void;
  onSave: (r: { field: string | null; fix: FixType; map?: Record<string, string>; max?: number; explain: string }) => void;
}> = ({ lang, sample, onCancel, onSave }) => {
  const t = T[lang];
  const said = fieldFromMessage(sample);
  const [field, setField] = useState<string>(said ?? '');
  const msgMax = maxFromMessage(sample);
  const [fix, setFix] = useState<FixType>(msgMax ? 'truncate' : 'replace');
  const [max, setMax] = useState(msgMax ?? 100);
  const [pairs, setPairs] = useState<[string, string][]>([['', '']]);
  const [explain, setExplain] = useState('');
  const ok = fix !== 'replace' || pairs.some(([a, b]) => a.trim() && b.trim());
  return (
    <div className="border-2 border-indigo-500 rounded-xl p-3 bg-white space-y-2" data-testid="inbox-teach-form">
      <div className="flex gap-3 flex-wrap items-center text-sm">
        <label>{t.field} <select data-testid="inbox-field" value={field} onChange={(e) => setField(e.target.value)} className="border border-slate-200 rounded px-2 py-1">
          <option value="">{t.wholeRow}</option>{FIELDS.map((f) => <option key={f} value={f}>{fieldLabel(f, lang)}</option>)}</select></label>
        <label>{t.how} <select data-testid="inbox-fix" value={fix} onChange={(e) => setFix(e.target.value as FixType)} className="border border-slate-200 rounded px-2 py-1">
          {FIXES.map((f) => <option key={f} value={f}>{t.fix[f]}</option>)}</select></label>
        {fix === 'truncate' && <label>{t.maxLen} <input type="number" min={1} value={max} onChange={(e) => setMax(Number(e.target.value) || 1)} className="border border-slate-200 rounded px-1 w-20" /></label>}
      </div>
      {fix === 'replace' && (
        <div className="text-sm space-y-1">{pairs.map(([a, b], i) => (
          <div key={i} className="flex gap-2 items-center">
            <input aria-label={t.from} placeholder={t.from} data-testid={`inbox-from-${i}`} value={a} onChange={(e) => setPairs((p) => p.map((x, j) => (j === i ? [e.target.value, x[1]] : x)))} className="border border-slate-200 rounded px-2 py-0.5" />
            <span>←</span>
            <input aria-label={t.to} placeholder={t.to} data-testid={`inbox-to-${i}`} dir="ltr" value={b} onChange={(e) => setPairs((p) => p.map((x, j) => (j === i ? [x[0], e.target.value] : x)))} className="border border-slate-200 rounded px-2 py-0.5" />
          </div>))}
          <button type="button" onClick={() => setPairs((p) => [...p, ['', '']])} className="text-indigo-700 text-xs">{t.addPair}</button>
        </div>
      )}
      <input aria-label={t.explain} placeholder={`${t.explain} — ${sample}`} value={explain} onChange={(e) => setExplain(e.target.value)} className="w-full border border-slate-200 rounded px-2 py-1 text-sm" />
      <div className="flex gap-2">
        <button disabled={!ok} data-testid="inbox-save" onClick={() => onSave({
          field: field || null, fix, explain: explain || sample,
          map: fix === 'replace' ? Object.fromEntries(pairs.filter(([a, b]) => a.trim() && b.trim())) : undefined,
          max: fix === 'truncate' ? max : undefined,
        })} className="bg-indigo-600 disabled:opacity-50 text-white rounded-md px-3 py-1.5 text-sm font-semibold">{t.save}</button>
        <button onClick={onCancel} className="border border-slate-200 rounded-md px-3 py-1.5 text-sm">{t.cancel}</button>
      </div>
    </div>
  );
};

export default LearningTab;
