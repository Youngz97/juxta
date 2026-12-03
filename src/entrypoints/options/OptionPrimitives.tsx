import type { ReactNode } from 'react';

export function SectionCard(props: {
  title: string;
  description?: string;
  badge?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs">
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-slate-900">{props.title}</h2>
          {props.description && (
            <p className="mt-0.5 text-xs text-slate-500">{props.description}</p>
          )}
        </div>
        {props.badge}
      </div>
      {props.children}
    </section>
  );
}

export function ChoiceGrid<T extends string>(props: {
  value: T;
  options: ReadonlyArray<{ value: T; label: string; description?: string }>;
  columns?: 2 | 3;
  onChange: (value: T) => void;
}) {
  const colsClass = props.columns === 3 ? 'grid-cols-3' : 'grid-cols-2';
  return (
    <div className={`grid ${colsClass} gap-2`}>
      {props.options.map((opt) => (
        <button
          key={opt.value}
          type="button"
          title={opt.description}
          onClick={() => props.onChange(opt.value)}
          className={`cursor-pointer rounded-lg border px-3 py-2 text-xs font-medium transition ${
            props.value === opt.value
              ? 'border-blue-500 bg-blue-50 text-blue-700'
              : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
          }`}
        >
          {opt.label}
        </button>
      ))}
    </div>
  );
}

export function ToggleCard(props: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: string;
  hint?: string;
}) {
  return (
    <label className="flex cursor-pointer items-start justify-between gap-3 rounded-xl border border-slate-200 px-3.5 py-2.5">
      <span>
        <span className="block text-sm font-medium text-slate-800">{props.label}</span>
        {props.hint && <span className="mt-0.5 block text-xs text-slate-500">{props.hint}</span>}
      </span>
      <input
        type="checkbox"
        className="mt-1 h-4 w-4 cursor-pointer accent-blue-600"
        checked={props.checked}
        onChange={(e) => props.onChange(e.target.checked)}
      />
    </label>
  );
}
