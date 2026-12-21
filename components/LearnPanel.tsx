/**
 * Phase 7 — after an upload: the rejected rows grouped by the platform's
 * message, what the tool does with each, and "teach the tool" for a message
 * it does not know yet. All decisions come from utils/core/learning.
 */
import React, { useMemo, useState } from 'react';
import {
  guessField, maxFromMessage, normValue, teach, type FixType, type LearnedRule, type RejectGroup, type RejectionLike,
} from '../utils/core/learning';
import { fieldLabel, type TargetField } from '../utils/core/mapping';
import { updateLearning } from '../services/learningStore';
import { arRows, enCount } from '../utils/core/plural';

export interface GroupRows {
  /** field → value, one per rejected row of the group (from the uploaded file). */
  rejected: Record<string, unknown>[];
  /** The same for the rows the platform accepted. */
  accepted: Record<string, unknown>[];
  /** The fields the uploaded file has. */
  fields: string[];
}

interface Props<R extends RejectionLike> {
  lang: 'ar' | 'en';
  groups: RejectGroup<R>[];
  rowsOf: (g: RejectGroup<R>) => GroupRows;
  /** The client's hash — empty when not known (then "this client only" is off). */
  client: string;
  busy?: boolean;
  /** A rule was saved: its one-line description (for the Zoho note). */
  onTaught: (line: string) => void;
}

const T = {
  ar: {
    title: (n: number) => `المرفوض مجمّع حسب رسالة المنصة (${arRows(n)})`,
    cols: ['رسالة المنصة', 'صفوف', 'الأداة تعرفها؟', 'وش بتسوي الأداة'],
    status: { known: 'معروفة', existing: 'موجودة من قبل', new: 'جديدة', info: 'معروفة — بدون إصلاح' },
    teach: 'علّم الأداة', reteach: 'غيّر القاعدة',
    existing: 'ما تعيد رفعها — موجودة في الحساب من قبل (تقرير المنتجات الموجودة)',
    manual: 'صلّحها يدوي في "صلّح وأعد رفع المرفوض"',
    form: 'علّم الأداة:', rows: (n: number) => arRows(n), sample: 'الصفوف المرفوضة', field: 'العمود', wholeRow: '— الصف كامل —',
    found: 'الأداة لقت العمود بنفسها', how: 'وش الحل؟',
    fix: {
      replace: ['استبدل القيمة', 'كل قيمة مرفوضة ← القيمة الصحيحة'],
      clear: ['امسح الخانة', 'المنصة تحط الافتراضي'],
      truncate: ['قصّ النص', 'لأقصى طول تقبله المنصة'],
      number: ['نظّف الرقم', 'أرقام عربية، عملة، فواصل'],
      skip: ['تخطَّ الصف', 'وحطّه في تقرير العميل'],
      ask: ['ما أعرف — اسألني كل مرة', 'الأداة توقف عنده وتسألك'],
    } as Record<FixType, [string, string]>,
    maxLen: 'أقصى طول', explain: 'الشرح اللي يطلع في التقرير وملاحظة Zoho', scope: 'تنطبق على', all: 'كل العملاء', client: 'هذا العميل بس',
    save: (n: number) => `✓ احفظ القاعدة (${arRows(n)})`, cancel: 'إلغاء', note: 'المرة الجاية تنصلح قبل الرفع بدون سؤال.',
    needMap: 'اكتب القيمة الصحيحة لكل قيمة', saved: 'انحفظت القاعدة',
    does: {
      replace: (r: LearnedRule) => `تستبدل ${Object.entries(r.map ?? {}).slice(0, 3).map(([a, b]) => `${a} ← ${b}`).join(' · ')}`,
      clear: (r: LearnedRule, f: string) => `تمسح ${f} وتعيد رفعها`,
      truncate: (r: LearnedRule, f: string) => `تقصّ ${f} لـ ${r.max} حرف`,
      number: (r: LearnedRule, f: string) => `تنظّف ${f} وتعيد رفعها`,
      skip: () => 'تتخطى الصف وتحطّه في التقرير',
      ask: () => 'تسألك عند إعادة الرفع',
    },
  },
  en: {
    title: (n: number) => `Rejected rows by platform message (${n})`,
    cols: ['Platform message', 'Rows', 'Known?', 'What the tool does'],
    status: { known: 'known', existing: 'already there', new: 'new', info: 'known — no fix' },
    teach: 'Teach the tool', reteach: 'Change the rule',
    existing: 'Not re-uploaded — already in the account (existing products report)',
    manual: 'Fix by hand in "Fix and re-upload rejected"',
    form: 'Teach the tool:', rows: (n: number) => enCount(n, 'row'), sample: 'Rejected rows', field: 'Column', wholeRow: '— whole row —',
    found: 'The tool found the column itself', how: 'What fixes it?',
    fix: {
      replace: ['Replace the value', 'each rejected value → the right one'],
      clear: ['Clear the cell', 'the platform uses its default'],
      truncate: ['Shorten the text', 'to the longest the platform takes'],
      number: ['Clean the number', 'Arabic digits, currency, separators'],
      skip: ['Skip the row', 'and list it in the client report'],
      ask: ['Not sure — ask me each time', 'the tool stops and asks'],
    } as Record<FixType, [string, string]>,
    maxLen: 'Longest', explain: 'Explanation for the report and the Zoho note', scope: 'Applies to', all: 'All clients', client: 'This client only',
    save: (n: number) => `✓ Save the rule (${enCount(n, 'row')})`, cancel: 'Cancel', note: 'Next time it is fixed before the upload, without asking.',
    needMap: 'Type the right value for each value', saved: 'Rule saved',
    does: {
      replace: (r: LearnedRule) => `Replaces ${Object.entries(r.map ?? {}).slice(0, 3).map(([a, b]) => `${a} → ${b}`).join(' · ')}`,
      clear: (r: LearnedRule, f: string) => `Clears ${f} and re-uploads`,
      truncate: (r: LearnedRule, f: string) => `Shortens ${f} to ${r.max} characters`,
      number: (r: LearnedRule, f: string) => `Cleans ${f} and re-uploads`,
      skip: () => 'Skips the row, lists it in the report',
      ask: () => 'Asks you at the re-upload',
    },
  },
};

const PILL: Record<RejectGroup['status'], string> = {
  known: 'bg-emerald-50 text-emerald-700', existing: 'bg-slate-100 text-slate-600', new: 'bg-amber-50 text-amber-700', info: 'bg-sky-50 text-sky-700',
};
const FIXES: FixType[] = ['replace', 'clear', 'truncate', 'number', 'skip', 'ask'];
const label = (f: string | null | undefined, lang: 'ar' | 'en') => (f ? fieldLabel(f as TargetField, lang) : '');

function LearnPanel<R extends RejectionLike>({ lang, groups, rowsOf, client, busy, onTaught }: Props<R>) {
  const t = T[lang];
  const [open, setOpen] = useState<string | null>(null);
  const total = groups.reduce((n, g) => n + g.items.length, 0);

  const does = (g: RejectGroup<R>): React.ReactNode => {
    if (g.status === 'existing') return t.existing;
    const m = g.match;
    if (m?.kind === 'learned') return t.does[m.rule.fix](m.rule, label(m.rule.field, lang));
    if (m?.kind === 'builtin') return <>{m.rule[lang]}{!m.rule.fix && <span className="text-slate-400"> — {t.manual}</span>}</>;
    return null;
  };

  return (
    <div data-testid="learn-groups">
      <h4 className="font-semibold text-sm mb-2">{t.title(total)}</h4>
      <table className="w-full text-sm">
        <thead><tr className="bg-slate-50 text-slate-500">{t.cols.map((c) => <th key={c} className="text-start p-2 font-semibold">{c}</th>)}</tr></thead>
        <tbody>{groups.map((g, i) => (
          <tr key={g.key} className={`border-t border-slate-100 ${g.status === 'new' ? 'bg-red-50/40' : ''}`} data-testid={`learn-group-${i}`} data-status={g.status}>
            <td className="p-2"><code dir="ltr" className="bg-slate-50 border border-slate-200 rounded px-1.5 py-0.5 text-xs">{g.sample}</code></td>
            <td className="p-2">{g.items.length}</td>
            <td className="p-2"><span className={`px-2 py-0.5 rounded-full text-xs font-semibold ${PILL[g.status]}`}>{t.status[g.status]}</span></td>
            <td className="p-2">
              {does(g)}
              {g.status !== 'existing' && (
                <button onClick={() => setOpen(open === g.key ? null : g.key)} disabled={busy} data-testid={`teach-${i}`}
                  className={`ms-2 rounded-md px-2.5 py-1 text-xs font-semibold ${g.status === 'new' ? 'bg-indigo-600 text-white' : 'border border-slate-200'}`}>
                  {g.status === 'new' ? t.teach : t.reteach}</button>
              )}
            </td>
          </tr>
        ))}</tbody>
      </table>
      {groups.filter((g) => g.key === open).map((g) => (
        <TeachForm key={g.key} lang={lang} group={g} rows={rowsOf(g)} client={client}
          onDone={(line) => { setOpen(null); onTaught(line); }} onCancel={() => setOpen(null)} />
      ))}
    </div>
  );
}

function TeachForm<R extends RejectionLike>({ lang, group, rows, client, onDone, onCancel }: {
  lang: 'ar' | 'en'; group: RejectGroup<R>; rows: GroupRows; client: string; onDone: (line: string) => void; onCancel: () => void;
}) {
  const t = T[lang];
  const guessed = useMemo(() => guessField(group.sample, rows.rejected, rows.accepted, rows.fields), [group, rows]);
  const old = group.match?.kind === 'learned' ? group.match.rule : undefined;
  const [field, setField] = useState<string | null>(old?.field ?? guessed);
  const msgMax = maxFromMessage(group.sample);
  const [fix, setFix] = useState<FixType>(old?.fix ?? (msgMax ? 'truncate' : 'replace'));
  const [max, setMax] = useState<number>(old?.max ?? msgMax ?? 100);
  const [explain, setExplain] = useState(old?.explain ?? '');
  const [scope, setScope] = useState<'all' | 'client'>(old && old.scope !== 'all' ? 'client' : 'all');
  const values = field ? rows.rejected.map((r) => r[field]) : [];
  const distinct = [...new Map(values.map((v) => [normValue(v), String(v ?? '').trim()])).entries()].filter(([k]) => k);
  const [map, setMap] = useState<Record<string, string>>(() => Object.fromEntries(Object.entries(old?.map ?? {})));
  const mapReady = fix !== 'replace' || (distinct.length > 0 && distinct.every(([k]) => (map[k] ?? '').trim()));

  const save = () => {
    const rule = {
      key: group.key, sample: group.sample, field, fix,
      map: fix === 'replace' ? Object.fromEntries(distinct.map(([k]) => [k, map[k] ?? ''])) : undefined,
      max: fix === 'truncate' || ((fix === 'skip' || fix === 'ask') && msgMax) ? max : undefined,
      explain: explain || group.sample, scope: scope === 'client' && client ? client : 'all',
      values, rows: group.items.length,
    };
    updateLearning((s) => teach(s, rule));
    const what = fix === 'replace' ? distinct.map(([k, v]) => `${v} ← ${map[k]}`).join('، ') : t.fix[fix][0];
    onDone(`${label(field, lang) || group.sample}: ${what}`);
  };

  return (
    <div className="mt-3 border-2 border-indigo-500 rounded-xl p-4 bg-white" data-testid="teach-form">
      <div className="flex justify-between items-center gap-2 flex-wrap">
        <h4 className="font-semibold">{t.form} <code dir="ltr" className="bg-slate-50 border border-slate-200 rounded px-1.5 py-0.5 text-xs">{group.sample}</code></h4>
        <span className="px-2 py-0.5 rounded-full text-xs font-semibold bg-amber-50 text-amber-700">{t.rows(group.items.length)}</span>
      </div>
      <div className="grid md:grid-cols-2 gap-4 mt-3">
        <div>
          <label className="text-xs font-bold text-slate-500 block mb-1" htmlFor="teach-field">{t.field}</label>
          <select id="teach-field" data-testid="teach-field" value={field ?? ''} onChange={(e) => setField(e.target.value || null)} className="border border-slate-200 rounded-md px-2 py-1 text-sm">
            <option value="">{t.wholeRow}</option>
            {rows.fields.map((f) => <option key={f} value={f}>{label(f, lang)}</option>)}
          </select>
          {guessed && field === guessed && <span className="text-xs text-indigo-700 ms-2">🧠 {t.found}</span>}
          <div className="text-xs font-bold text-slate-500 mt-3 mb-1">{t.sample}</div>
          <table className="w-full text-sm">
            <tbody>{group.items.slice(0, 8).map((it, i) => (
              <tr key={i} className="border-t border-slate-100">
                <td className="p-1 font-mono text-xs" dir="ltr">{it.sku ?? it.row ?? ''}</td>
                <td className="p-1">{it.name ?? ''}</td>
                <td className="p-1 font-semibold">{field ? String(rows.rejected[i]?.[field] ?? '') : ''}</td>
              </tr>))}</tbody>
          </table>
        </div>
        <div>
          <div className="text-xs font-bold text-slate-500 mb-1">{t.how}</div>
          <div className="space-y-1.5">{FIXES.map((f) => (
            <label key={f} className={`flex gap-2 items-start border rounded-lg p-2 cursor-pointer text-sm ${fix === f ? 'border-indigo-500 bg-indigo-50' : 'border-slate-200'}`}>
              <input type="radio" name="teach-fix" checked={fix === f} onChange={() => setFix(f)} data-testid={`teach-fix-${f}`} />
              <div className="flex-1"><b>{t.fix[f][0]}</b> <span className="text-slate-500">— {t.fix[f][1]}</span>
                {f === 'replace' && fix === 'replace' && (
                  <table className="mt-1">{/* one row per distinct rejected value */}
                    <tbody>{distinct.map(([k, shown], i) => (
                      <tr key={k}><td className="pe-2">{shown}</td><td className="pe-2">←</td>
                        <td><input data-testid={`teach-map-${i}`} aria-label={shown} className="border border-slate-200 rounded px-1.5 py-0.5 w-32" dir="ltr"
                          value={map[k] ?? ''} onChange={(e) => setMap((m) => ({ ...m, [k]: e.target.value }))} /></td></tr>))}</tbody>
                  </table>
                )}
                {f === 'truncate' && fix === 'truncate' && (
                  <span className="ms-2">{t.maxLen} <input type="number" min={1} data-testid="teach-max" className="border border-slate-200 rounded px-1 w-20" value={max} onChange={(e) => setMax(Number(e.target.value) || 1)} /></span>
                )}
              </div>
            </label>))}</div>
        </div>
      </div>
      <div className="grid md:grid-cols-2 gap-4 mt-3">
        <div>
          <label className="text-xs font-bold text-slate-500 block mb-1" htmlFor="teach-explain">{t.explain}</label>
          <input id="teach-explain" data-testid="teach-explain" className="w-full border border-slate-200 rounded-md px-2 py-1 text-sm" value={explain} placeholder={group.sample} onChange={(e) => setExplain(e.target.value)} />
        </div>
        <div>
          <div className="text-xs font-bold text-slate-500 mb-1">{t.scope}</div>
          <div className="inline-flex border border-slate-200 rounded-md overflow-hidden text-sm">
            <button type="button" data-testid="teach-scope-all" onClick={() => setScope('all')} className={`px-3 py-1 ${scope === 'all' ? 'bg-indigo-600 text-white' : 'bg-white'}`}>{t.all}</button>
            <button type="button" data-testid="teach-scope-client" disabled={!client} onClick={() => setScope('client')} className={`px-3 py-1 disabled:opacity-40 ${scope === 'client' ? 'bg-indigo-600 text-white' : 'bg-white'}`}>{t.client}</button>
          </div>
        </div>
      </div>
      <div className="flex items-center gap-3 mt-4 flex-wrap">
        <button onClick={save} disabled={!mapReady} data-testid="teach-save" className="bg-indigo-600 disabled:opacity-50 text-white font-semibold px-4 py-2 rounded-lg text-sm">{t.save(group.items.length)}</button>
        <button onClick={onCancel} className="border border-slate-200 px-3 py-2 rounded-lg text-sm">{t.cancel}</button>
        <span className="text-xs text-slate-500">{mapReady ? t.note : t.needMap}</span>
      </div>
    </div>
  );
}

export default LearnPanel;
