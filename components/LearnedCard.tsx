/**
 * Phase 7 — in phase 3: what the rules the tool learned from earlier uploads
 * did to this file before it is uploaded. The fixes are ordinary phase 3 edits
 * (`ReviewEdits`), so they can be undone like any edit; "ask" rules wait for
 * the user.
 */
import React from 'react';
import type { LearnedFix, LearnedRule } from '../utils/core/learning';
import { fieldLabel, type TargetField } from '../utils/core/mapping';
import { arPlural, arRows, enCount } from '../utils/core/plural';

const T = {
  ar: {
    title: '🧠 تعلّمتها الأداة من رفعات سابقة',
    sub: (n: number) => `${arPlural(n, { zero: 'ولا صف', one: 'صف واحد كان بينرفض', two: 'صفين كانوا بينرفضون', few: '{n} صفوف كانت بتنرفض', many: '{n} صف كانت بتنرفض' })} مثل المرات اللي فاتت — الأداة صلحتها قبل الرفع.`,
    rows: (n: number) => arRows(n), seen: (u: number, last: string) => `المنصة رفضتها في ${u} رفعة · آخر مرة ${last}`,
    fixed: 'انصلحت', skipped: 'بتتخطى', undo: 'تراجع', undone: 'تراجعت', redo: 'رجّعها',
    ask: 'تحتاج قرارك', apply: 'طبّق المقترح', keep: 'خلّها', learned: 'متعلَّمة',
  },
  en: {
    title: '🧠 Learned from earlier uploads',
    sub: (n: number) => `${enCount(n, 'row')} would have been rejected like last time — the tool fixed them before the upload.`,
    rows: (n: number) => enCount(n, 'row'), seen: (u: number, last: string) => `Rejected by the platform in ${u} uploads · last ${last}`,
    fixed: 'fixed', skipped: 'skipped', undo: 'Undo', undone: 'undone', redo: 'Redo',
    ask: 'needs your decision', apply: 'Apply the suggestion', keep: 'Keep', learned: 'learned',
  },
};

export interface LearnedGroup {
  rule: LearnedRule;
  fixes: LearnedFix[];
  /** The fixes are in the edits now. */
  on: boolean;
}

interface Props {
  lang: 'ar' | 'en';
  groups: LearnedGroup[];
  onToggle: (ruleId: string, on: boolean) => void;
  onApplyAsk: (ruleId: string) => void;
  onKeepAsk: (ruleId: string) => void;
}

const LearnedCard: React.FC<Props> = ({ lang, groups, onToggle, onApplyAsk, onKeepAsk }) => {
  const t = T[lang];
  if (!groups.length) return null;
  const fixedRows = new Set(groups.filter((g) => g.on && g.rule.fix !== 'ask').flatMap((g) => g.fixes.map((f) => f.row))).size;
  return (
    <div className="bg-white rounded-xl border border-indigo-200 p-4" data-testid="review-learned">
      <h3 className="font-semibold">{t.title}</h3>
      {fixedRows > 0 && <div className="text-sm text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg px-3 py-2 mt-2">{t.sub(fixedRows)}</div>}
      <div className="mt-2">{groups.map((g) => {
        const ask = g.rule.fix === 'ask';
        const skip = g.rule.fix === 'skip';
        const field = g.rule.field ? fieldLabel(g.rule.field as TargetField, lang) : '';
        const rows = new Set(g.fixes.map((f) => f.row)).size;
        return (
          <div key={g.rule.id} className="grid grid-cols-[28px_1fr_auto] gap-3 items-center py-2.5 border-b border-slate-100 last:border-0" data-testid={`learned-${g.rule.id}`}>
            <div className={`w-7 h-7 rounded-lg grid place-items-center font-bold ${ask ? 'bg-amber-50 text-amber-700' : 'bg-emerald-50 text-emerald-700'}`}>{ask ? '!' : '✓'}</div>
            <div>
              <b>{g.rule.explain || g.rule.sample}</b>{field && <span className="text-slate-500"> · {field}</span>}
              <span className="ms-2 text-[11px] px-1.5 py-0.5 rounded-full bg-indigo-50 text-indigo-700 font-semibold">{t.learned}</span>
              <div className="text-xs text-slate-500 mt-0.5">{t.rows(rows)} · {t.seen(g.rule.uploads, g.rule.last.slice(0, 10))}</div>
            </div>
            {ask ? (
              <div className="flex gap-2 items-center">
                <span className="text-xs px-2 py-0.5 rounded-full bg-amber-50 text-amber-700 font-semibold">{t.ask}</span>
                {g.fixes.some((f) => f.fix.kind === 'ask' && f.fix.suggestion !== undefined) && (
                  <button onClick={() => onApplyAsk(g.rule.id)} data-testid={`learned-apply-${g.rule.id}`} className="border border-slate-200 rounded-md px-2 py-1 text-xs">{t.apply}</button>
                )}
                <button onClick={() => onKeepAsk(g.rule.id)} className="border border-slate-200 rounded-md px-2 py-1 text-xs">{t.keep}</button>
              </div>
            ) : (
              <div className="flex gap-2 items-center">
                <span className={`text-xs px-2 py-0.5 rounded-full font-semibold ${g.on ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-500'}`}>{g.on ? (skip ? t.skipped : t.fixed) : t.undone}</span>
                <button onClick={() => onToggle(g.rule.id, !g.on)} data-testid={`learned-toggle-${g.rule.id}`} className="border border-slate-200 rounded-md px-2 py-1 text-xs">{g.on ? t.undo : t.redo}</button>
              </div>
            )}
          </div>
        );
      })}</div>
    </div>
  );
};

export default LearnedCard;
