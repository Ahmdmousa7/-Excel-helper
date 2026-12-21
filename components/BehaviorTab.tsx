/**
 * "Behavior monitor": how the tool behaved on each file opened in Auto Import —
 * runs, where files stopped, the rules and how the user decided, internal
 * errors — numbers and rule names only (see utils/core/behavior.ts). Kept on
 * this device; exported as a JSON file to share.
 */
import React, { useMemo, useState } from 'react';
import { Download } from 'lucide-react';
import type { LogEntry } from '../types';
import {
  summarize, ruleTable, alerts, oosStat, inRange, exportBehavior, ruleLabel, blocksOf, decisionsOf, EMPTY_BEHAVIOR,
  type Alert, type BehaviorRun,
} from '../utils/core/behavior';
import { useBehavior, updateBehavior } from '../services/behaviorStore';
import { downloadBytes } from '../services/download';
import { arStamp } from '../utils/core/upload';
import { arPlural } from '../utils/core/plural';
import { expandRowProps } from './expandRow';

interface Props {
  language?: string;
  addLog: (msg: string, type?: LogEntry['type']) => void;
}

const fmt = (n: number, d = 0) => n.toLocaleString('en-US', { maximumFractionDigits: d });

const T = {
  ar: {
    title: 'مراقبة سلوك الأداة',
    sub: 'تتسجّل كل مرة تفتح ملف في الاستيراد التلقائي، سواء رفعت فعلاً أو جرّبت بدون رفع.',
    rangeLabel: 'الفترة',
    range: { 7: 'آخر 7 أيام', 30: 'آخر 30 يوم', 90: 'آخر 90 يوم', all: 'الكل' } as Record<string, string>,
    exp: 'تصدير السجل', clear: 'مسح', clearAsk: 'تمسح السجل كامل؟ ما يرجع.', on: 'التسجيل شغّال', off: 'التسجيل موقوف',
    kRuns: 'مرات التشغيل', kRunsSub: (d: number, u: number) => `${fmt(d)} تجربة · ${fmt(u)} رفع`,
    kReached: 'ملفات وصلت للرفع', of: (n: number) => `من ${fmt(n)}`, kStopped: (n: number) => `${fmt(n)} وقفت في المرحلة 3`,
    kDecisions: 'متوسط القرارات لكل ملف', kReview: (s: number) => `وقت المراجعة ~${fmt(Math.max(1, Math.round(s / 60)))} دقايق`,
    kOverruled: 'خالفت فيها المقترح', kOverruledSub: (n: number) => `من ${fmt(n)} قرار`,
    kErrors: 'أخطاء داخلية', kErrorsSub: (p: number | null) => (p ? `أغلبها في المرحلة ${p}` : 'ما فيه'),
    alertsTitle: '⚠ تنبيهات: سلوك يحتاج نظرة', noAlerts: 'ما فيه شي يحتاج نظرة ✓', alertCols: ['التنبيه', 'ليش مهم', 'المرات'],
    alert: (a: Alert): [string, string, number] => {
      switch (a.kind) {
        case 'overruled': return [`تخالف المقترح في "${ruleLabel(a.rule, 'ar')}" ${fmt(a.rejected)} من ${fmt(a.decided)} مرة`, 'يمكن المقترح غلط ويحتاج يتغيّر', a.decided];
        case 'error': return [`خطأ داخلي في المرحلة ${a.phase}: ${a.where}`, 'الأداة وقفت. فيه نوع الخطأ والمكان بس، بدون قيم من الملف', a.count];
        case 'blocker': return [`"${ruleLabel(a.rule, 'ar')}" أوقف ملفات`, 'أكثر توقف في المرحلة 3 في هالفترة', a.files];
        case 'rejected-after-checks': return ['المنصة رفضت صفوف بعد ما عدّت الفحوصات', `فحص ناقص قبل الرفع (${fmt(a.rows)} صف)، والرسائل في "ما تعلّمته الأداة"`, a.uploads];
      }
    },
    rulesTitle: 'القواعد: كم مرة ظهرت، وكيف قررت', ruleCols: ['القاعدة', 'ملفات', 'صفوف', 'قبلت', 'رفضت'], auto: 'تلقائي',
    oosRule: '"خارج النطاق" مع رقم ضريبي', oosSplit: (o: number, s: number, w: number) => `خارج النطاق ${o} · S ${s}${w ? ` · بدون قرار ${w}` : ''}`,
    runsTitle: 'آخر التشغيلات', runCols: ['الوقت', 'النوع', 'صفوف', 'توقف', 'قرارات', 'النتيجة'],
    dry: 'تجربة', upload: 'رفع', clickRow: 'اضغط على أي صف تشوف تفاصيله: المراحل، والوقت في كل مرحلة، والقواعد اللي ظهرت.',
    result: (r: BehaviorRun): [string, 'ok' | 'warn' | 'bad'] => {
      if (r.errors.length) return [`خطأ في ${r.errors[r.errors.length - 1].phase}`, 'bad'];
      if (r.upload && !r.upload.dry) return [r.upload.rejected ? `تم · رفض ${fmt(r.upload.rejected)}` : 'تم', r.upload.rejected ? 'warn' : 'ok'];
      if (r.reached === 5) return ['وصل الرفع', 'ok'];
      return [`وقف في ${r.reached}`, 'warn'];
    },
    phases: 'الوقت في كل مرحلة', sec: 'ث', none: 'ما فيه تشغيلات في هالفترة — افتح ملف في الاستيراد التلقائي.',
    store: 'وين ينحفظ؟', s1: 'داخل الإضافة على هذا الجهاز بس، وما يروح لأي سيرفر. ينحفظ آخر 500 تشغيل وبعدها الأقدم ينحذف.',
    s2: 'ما ينحفظ اسم العميل ولا رقم التاسك ولا أسماء المنتجات ولا أسعارها ولا الباركود ولا الرقم الضريبي:', s2b: 'أرقام وأسماء قواعد بس.',
    s3: '"تصدير السجل" يطلّع ملف ترسله، ويتحلّل منه السلوك وتنقترح تعديلات.',
    exported: (n: number) => `تصدّر السجل: ${arPlural(n, { zero: 'ولا تشغيل', one: 'تشغيل واحد', two: 'تشغيلين', few: '{n} تشغيلات', many: '{n} تشغيل' })}`,
  },
  en: {
    title: 'Behavior monitor',
    sub: 'Recorded each time a file is opened in Auto Import, whether it was really uploaded or only tried.',
    rangeLabel: 'Period',
    range: { 7: 'Last 7 days', 30: 'Last 30 days', 90: 'Last 90 days', all: 'All' } as Record<string, string>,
    exp: 'Export log', clear: 'Clear', clearAsk: 'Clear the whole log? This cannot be undone.', on: 'Recording on', off: 'Recording off',
    kRuns: 'Runs', kRunsSub: (d: number, u: number) => `${fmt(d)} tries · ${fmt(u)} uploads`,
    kReached: 'Files that reached upload', of: (n: number) => `of ${fmt(n)}`, kStopped: (n: number) => `${fmt(n)} stopped in phase 3`,
    kDecisions: 'Decisions per file (avg)', kReview: (s: number) => `Review time ~${fmt(Math.max(1, Math.round(s / 60)))} min`,
    kOverruled: 'Suggestion overruled', kOverruledSub: (n: number) => `of ${fmt(n)} decisions`,
    kErrors: 'Internal errors', kErrorsSub: (p: number | null) => (p ? `Mostly in phase ${p}` : 'None'),
    alertsTitle: '⚠ Alerts: behavior worth a look', noAlerts: 'Nothing needs a look ✓', alertCols: ['Alert', 'Why it matters', 'Times'],
    alert: (a: Alert): [string, string, number] => {
      switch (a.kind) {
        case 'overruled': return [`"${ruleLabel(a.rule, 'en')}" overruled ${fmt(a.rejected)} of ${fmt(a.decided)} times`, 'The suggestion may be wrong', a.decided];
        case 'error': return [`Internal error in phase ${a.phase}: ${a.where}`, 'The tool stopped. Only the error type and place are kept, no file values', a.count];
        case 'blocker': return [`"${ruleLabel(a.rule, 'en')}" stopped files`, 'The most common stop in phase 3 in this period', a.files];
        case 'rejected-after-checks': return ['The platform rejected rows that passed the checks', `A check is missing before upload (${fmt(a.rows)} rows); the messages are in "What the tool learned"`, a.uploads];
      }
    },
    rulesTitle: 'Rules: how often, and how you decided', ruleCols: ['Rule', 'Files', 'Rows', 'Accepted', 'Rejected'], auto: 'Automatic',
    oosRule: '"Out of scope" with a VAT number', oosSplit: (o: number, s: number, w: number) => `Out of scope ${o} · S ${s}${w ? ` · unanswered ${w}` : ''}`,
    runsTitle: 'Latest runs', runCols: ['Time', 'Kind', 'Rows', 'Stops', 'Decisions', 'Result'],
    dry: 'Try', upload: 'Upload', clickRow: 'Click a row for its details: phases, time per phase, and the rules found.',
    result: (r: BehaviorRun): [string, 'ok' | 'warn' | 'bad'] => {
      if (r.errors.length) return [`Error in ${r.errors[r.errors.length - 1].phase}`, 'bad'];
      if (r.upload && !r.upload.dry) return [r.upload.rejected ? `Done · ${fmt(r.upload.rejected)} rejected` : 'Done', r.upload.rejected ? 'warn' : 'ok'];
      if (r.reached === 5) return ['Reached upload', 'ok'];
      return [`Stopped in ${r.reached}`, 'warn'];
    },
    phases: 'Time per phase', sec: 's', none: 'No runs in this period — open a file in Auto Import.',
    store: 'Where is it kept?', s1: 'Inside the extension on this device only; nothing goes to a server. The last 500 runs are kept, older ones are dropped.',
    s2: 'No client name, task number, product names, prices, barcodes or VAT number are kept:', s2b: 'numbers and rule names only.',
    s3: '"Export log" gives a file to share, to analyse the behavior and suggest changes.',
    exported: (n: number) => `Log exported: ${fmt(n)} runs`,
  },
};

const TONE = { ok: 'bg-emerald-50 text-emerald-700', warn: 'bg-amber-50 text-amber-700', bad: 'bg-red-50 text-red-700' };

const BehaviorTab: React.FC<Props> = ({ language = 'en', addLog }) => {
  const lang: 'ar' | 'en' = language === 'ar' ? 'ar' : 'en';
  const t = T[lang];
  const store = useBehavior();
  const [range, setRange] = useState<'7' | '30' | '90' | 'all'>('30');
  const [open, setOpen] = useState<string | null>(null);
  const runs = useMemo(() => inRange(store.runs, range === 'all' ? null : Number(range), new Date()), [store.runs, range]);
  const s = useMemo(() => summarize(runs), [runs]);
  const rules = useMemo(() => ruleTable(runs), [runs]);
  const warn = useMemo(() => alerts(runs), [runs]);
  const oos = useMemo(() => oosStat(runs), [runs]);
  const latest = useMemo(() => [...runs].sort((a, b) => b.at.localeCompare(a.at)).slice(0, 15), [runs]);
  const when = (iso: string) => (lang === 'ar'
    ? arStamp(new Date(iso)).replace(/^(\d+\/\d+)\/\d+/, '$1')
    : new Date(iso).toLocaleString('en-GB', { day: '2-digit', month: '2-digit', hour: 'numeric', minute: '2-digit', hour12: true }));

  const doExport = () => {
    downloadBytes(new Blob([exportBehavior(store)], { type: 'application/json' }), `rewaa-helper-behavior-${new Date().toISOString().slice(0, 10)}.json`, 'application/json');
    addLog(t.exported(store.runs.length), 'success');
  };
  const doClear = () => { if (window.confirm(t.clearAsk)) updateBehavior((st) => ({ ...EMPTY_BEHAVIOR, enabled: st.enabled, runs: [] })); };
  const toggle = () => updateBehavior((st) => ({ ...st, enabled: !st.enabled }));

  const kpi = (label: string, value: React.ReactNode, sub: string, tone = 'text-slate-900', id?: string) => (
    <div className="bg-white border border-slate-200 rounded-xl p-4" data-testid={id}>
      <div className="text-xs text-slate-500">{label}</div>
      <div className={`text-2xl font-bold ${tone}`}>{value}</div>
      <div className="text-xs text-slate-500">{sub}</div>
    </div>
  );

  return (
    <div className="space-y-4" dir={lang === 'ar' ? 'rtl' : 'ltr'} data-testid="behavior-tab">
      <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-bold">{t.title}</h2>
          <div className="text-xs text-slate-500">{t.sub}</div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={store.enabled} onChange={toggle} data-testid="behavior-enabled" /> {store.enabled ? t.on : t.off}</label>
          <select aria-label={t.rangeLabel} value={range} onChange={(e) => setRange(e.target.value as typeof range)} className="border border-slate-200 rounded-lg px-2 py-2 text-sm" data-testid="behavior-range">
            {(['7', '30', '90', 'all'] as const).map((k) => <option key={k} value={k}>{t.range[k]}</option>)}
          </select>
          <button onClick={doExport} className="border border-slate-200 bg-white px-3 py-2 rounded-lg text-sm flex items-center gap-1" data-testid="behavior-export"><Download size={14} /> {t.exp}</button>
          <button onClick={doClear} className="border border-slate-200 bg-white px-3 py-2 rounded-lg text-sm text-red-700" data-testid="behavior-clear">{t.clear}</button>
        </div>
      </div>

      {runs.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded-xl p-6 text-center text-slate-500" data-testid="behavior-empty">{t.none}</div>
      ) : <>
        <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
          {kpi(t.kRuns, fmt(s.runs), t.kRunsSub(s.dry, s.uploads), undefined, 'kpi-runs')}
          {kpi(t.kReached, <>{fmt(s.reachedUpload)} <span className="text-xs text-slate-500 font-normal">{t.of(s.runs)}</span></>, t.kStopped(s.stoppedIn3), undefined, 'kpi-reached')}
          {kpi(t.kDecisions, fmt(s.avgDecisions, 1), t.kReview(s.avgReview))}
          {kpi(t.kOverruled, s.decided ? `${Math.round((s.rejected / s.decided) * 100)}%` : '—', t.kOverruledSub(s.decided), s.rejected ? 'text-amber-700' : undefined, 'kpi-overruled')}
          {kpi(t.kErrors, fmt(s.errors), t.kErrorsSub(s.errorPhase), s.errors ? 'text-red-700' : undefined, 'kpi-errors')}
        </div>

        <div className={`rounded-xl p-4 border ${warn.length ? 'border-orange-200 bg-orange-50/40' : 'border-slate-200 bg-white'}`} data-testid="behavior-alerts">
          <h3 className="font-semibold mb-2">{t.alertsTitle}</h3>
          {warn.length === 0 ? <div className="text-sm text-slate-500">{t.noAlerts}</div> : (
            <table className="w-full text-sm">
              <thead><tr className="text-slate-500">{t.alertCols.map((c) => <th key={c} className="text-start p-2">{c}</th>)}</tr></thead>
              <tbody>
                {warn.map((a, i) => { const [what, why, n] = t.alert(a); return (
                  <tr key={i} className="border-t border-orange-100" data-testid={`alert-${a.kind}`}><td className="p-2">{what}</td><td className="p-2 text-xs text-slate-500">{why}</td><td className="p-2">{fmt(n)}</td></tr>
                ); })}
              </tbody>
            </table>
          )}
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div className="bg-white border border-slate-200 rounded-xl p-4">
            <h3 className="font-semibold mb-2">{t.rulesTitle}</h3>
            <table className="w-full text-sm" data-testid="behavior-rules">
              <thead><tr className="text-slate-500 bg-slate-50">{t.ruleCols.map((c) => <th key={c} className="text-start p-2">{c}</th>)}</tr></thead>
              <tbody>
                {rules.map((r) => (
                  <tr key={r.rule} className="border-t border-slate-100" data-testid={`rule-${r.rule}`}>
                    <td className="p-2">{ruleLabel(r.rule, lang)}</td><td className="p-2">{fmt(r.files)}</td><td className="p-2">{fmt(r.rows)}</td>
                    {r.auto ? <td colSpan={2} className="p-2 text-xs text-slate-500">{t.auto}</td> : <>
                      <td className="p-2">{fmt(r.accepted)}</td>
                      <td className={`p-2 ${r.rejected > r.accepted ? 'text-amber-700 font-semibold' : ''}`}>{fmt(r.rejected)}</td>
                    </>}
                  </tr>
                ))}
                {oos.files > 0 && (
                  <tr className="border-t border-slate-100"><td className="p-2">{t.oosRule}</td><td className="p-2">{fmt(oos.files)}</td><td className="p-2">{fmt(oos.rows)}</td><td colSpan={2} className="p-2 text-xs text-slate-500">{t.oosSplit(oos.oos, oos.s, oos.pending)}</td></tr>
                )}
              </tbody>
            </table>
          </div>
          <div className="bg-white border border-slate-200 rounded-xl p-4">
            <h3 className="font-semibold mb-2">{t.runsTitle}</h3>
            <table className="w-full text-sm" data-testid="behavior-runs">
              <thead><tr className="text-slate-500 bg-slate-50">{t.runCols.map((c) => <th key={c} className="text-start p-2">{c}</th>)}</tr></thead>
              <tbody>
                {latest.map((r) => { const [label, tone] = t.result(r); return (
                  <React.Fragment key={r.id}>
                    <tr className="border-t border-slate-100 cursor-pointer hover:bg-slate-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-sky-500" {...expandRowProps(open === r.id, () => setOpen(open === r.id ? null : r.id))} data-testid={`run-${r.id}`}>
                      <td className="p-2 whitespace-nowrap">{when(r.at)}</td>
                      <td className="p-2">{r.mode === 'upload' ? t.upload : t.dry}</td>
                      <td className="p-2">{fmt(r.rows)}</td><td className="p-2">{fmt(blocksOf(r))}</td><td className="p-2">{fmt(decisionsOf(r))}</td>
                      <td className="p-2"><span className={`px-2 py-0.5 rounded-full text-xs font-semibold whitespace-nowrap ${TONE[tone]}`}>{label}</span></td>
                    </tr>
                    {open === r.id && (
                      <tr className="bg-slate-50"><td colSpan={6} className="p-3 text-xs text-slate-600 space-y-1">
                        <div>{t.phases}: {([2, 3, 4, 5] as const).filter((p) => r.phases[p] !== undefined).map((p) => `${p}: ${fmt(r.phases[p]!, 1)}${t.sec}`).join(' · ') || '—'}</div>
                        <div>{Object.entries(r.rules).map(([k, v]) => `${ruleLabel(k, lang)} (${fmt(v!.rows)})`).join(' · ') || '—'}</div>
                        {r.errors.length > 0 && <div className="text-red-700">{r.errors.map((e) => `${e.phase}: ${e.type} @ ${e.where}`).join(' · ')}</div>}
                      </td></tr>
                    )}
                  </React.Fragment>
                ); })}
              </tbody>
            </table>
            <div className="text-xs text-slate-500 mt-2">{t.clickRow}</div>
          </div>
        </div>
      </>}

      <div className="rounded-xl p-4 bg-emerald-50 border border-emerald-200 text-sm text-emerald-900 leading-7" data-testid="behavior-privacy">
        🔒 <b>{t.store}</b> {t.s1}<br />{t.s2} <b>{t.s2b}</b><br />{t.s3}
      </div>
    </div>
  );
};

export default BehaviorTab;
