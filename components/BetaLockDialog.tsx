/**
 * The beta PIN window (prototype design/beta-lock-prototype.html, screens B and C).
 */
import React, { useEffect, useRef, useState } from 'react';
import { Lock } from 'lucide-react';
import { checkPin, PIN_LENGTH, waitMs } from '../utils/core/betaLock';
import { noteFail, readFails, rememberUnlock } from '../services/betaLockStore';

interface Props {
  language: 'ar' | 'en';
  onUnlocked: () => void;
  onCancel: () => void;
}

const T = {
  ar: {
    title: 'نسخة تجريبية', body: 'أدوات Rewaa Helper لسا تحت التجربة.', ask: 'أدخل الرمز عشان تفتحها.', pin: 'الرمز',
    wrong: 'الرمز غير صحيح. حاول مرة ثانية.', wait: (s: number) => `محاولات كثيرة غلط — انتظر ${s} ثانية.`,
    remember: 'تذكّرني على هذا الجهاز', open: 'افتح', cancel: 'إلغاء', checking: 'جاري التحقق…',
  },
  en: {
    title: 'Beta version', body: 'The Rewaa Helper tools are still in beta.', ask: 'Enter the PIN to open them.', pin: 'PIN',
    wrong: 'Wrong PIN. Try again.', wait: (s: number) => `Too many wrong tries — wait ${s} seconds.`,
    remember: 'Remember me on this device', open: 'Open', cancel: 'Cancel', checking: 'Checking…',
  },
};

const BetaLockDialog: React.FC<Props> = ({ language, onUnlocked, onCancel }) => {
  const t = T[language];
  const [pin, setPin] = useState('');
  const [remember, setRemember] = useState(true);
  const [wrong, setWrong] = useState(false);
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(Date.now());
  const input = useRef<HTMLInputElement>(null);
  const form = useRef<HTMLFormElement>(null);
  const { fails, at } = readFails();
  const wait = waitMs(fails, at, now);

  // Focus moves into the window and comes back to what opened it when it closes.
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    input.current?.focus();
    return () => before?.focus?.();
  }, []);
  // Count the lockout down while it lasts.
  useEffect(() => {
    if (!wait) return;
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [wait]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { onCancel(); return; }
      // Tab stays inside the window.
      if (e.key !== 'Tab' || !form.current) return;
      const items = [...form.current.querySelectorAll<HTMLElement>('input:not([disabled]), button:not([disabled])')];
      if (!items.length) return;
      const first = items[0]; const last = items[items.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onCancel]);

  const submit = async () => {
    if (busy || wait || pin.length !== PIN_LENGTH) return;
    setBusy(true);
    const ok = await checkPin(pin);
    setBusy(false);
    if (ok) { rememberUnlock(remember); onUnlocked(); return; }
    noteFail();
    setWrong(true); setPin(''); setNow(Date.now());
    input.current?.focus();
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4" dir={language === 'ar' ? 'rtl' : 'ltr'}
      onMouseDown={(e) => { if (e.target === e.currentTarget) onCancel(); }}>
      <form ref={form} role="dialog" aria-modal="true" aria-labelledby="beta-lock-title" data-testid="beta-lock"
        className="bg-white rounded-2xl shadow-2xl w-full max-w-sm p-7 text-center"
        onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        <Lock className="mx-auto text-amber-500" size={30} />
        <h2 id="beta-lock-title" className="text-lg font-bold mt-2">{t.title}</h2>
        <p className="text-slate-500 text-sm mt-1 mb-4 leading-6">{t.body}<br />{t.ask}</p>
        {/* One real input; the boxes are its picture. */}
        <label className="relative block mx-auto w-fit cursor-text" dir="ltr">
          <span className="sr-only">{t.pin}</span>
          <input ref={input} value={pin} inputMode="numeric" autoComplete="off" maxLength={PIN_LENGTH} disabled={!!wait} data-testid="beta-pin"
            onChange={(e) => { setPin(e.target.value.replace(/\D/g, '').slice(0, PIN_LENGTH)); setWrong(false); }}
            className="absolute inset-0 opacity-0" aria-invalid={wrong} />
          <span className="flex gap-2" aria-hidden="true">
            {Array.from({ length: PIN_LENGTH }, (_, i) => (
              <span key={i} className={`w-11 h-13 py-3 rounded-lg border-2 text-xl font-bold flex items-center justify-center
                ${wrong ? 'border-red-400 bg-red-50' : i < pin.length ? 'border-indigo-500' : 'border-slate-300'}`}>
                {i < pin.length || wrong ? '•' : ''}
              </span>
            ))}
          </span>
        </label>
        <div className="min-h-[1.5rem] mt-2 text-sm text-red-700" role="alert" data-testid="beta-error">
          {wait ? t.wait(Math.ceil(wait / 1000)) : wrong ? t.wrong : ''}
        </div>
        <label className="flex items-center justify-center gap-2 text-sm text-slate-600 my-3">
          <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} data-testid="beta-remember" /> {t.remember}
        </label>
        <button type="submit" disabled={busy || !!wait || pin.length !== PIN_LENGTH} data-testid="beta-open"
          className="w-full bg-indigo-600 disabled:opacity-50 text-white font-bold rounded-lg py-2.5">{busy ? t.checking : t.open}</button>
        <button type="button" onClick={onCancel} className="w-full border border-slate-200 rounded-lg py-2.5 mt-2 font-semibold">{t.cancel}</button>
      </form>
    </div>
  );
};

export default BetaLockDialog;
