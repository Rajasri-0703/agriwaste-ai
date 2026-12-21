import type { Language } from '../i18n/translations.ts';
import { TRANSLATIONS } from '../i18n/translations.ts';
import type { OrderItem, OrderStatus } from '../types.ts';

export function getStatusLabel(status: OrderStatus, lang: Language): string {
  const t = TRANSLATIONS[lang];
  const key = `status_${status}` as keyof typeof t;
  return (t[key] as string) || status;
}

const WORKFLOW_STEPS: Array<{ key: string; labelEn: string; labelTe: string }> = [
  { key: 'created', labelEn: 'Created', labelTe: 'సృష్టించబడింది' },
  { key: 'accepted', labelEn: 'Accepted', labelTe: 'అంగీకరించబడింది' },
  { key: 'on_the_way', labelEn: 'On the Way', labelTe: 'వస్తున్నారు' },
  { key: 'arrived', labelEn: 'Arrived', labelTe: 'చేరుకున్నారు' },
  { key: 'picked_up', labelEn: 'Picked Up', labelTe: 'తీసుకోబడింది' },
  { key: 'confirmed', labelEn: 'Both Confirm', labelTe: 'ఇద్దరి నిర్ధారణ' },
  { key: 'completed', labelEn: 'Sale Completed', labelTe: 'పూర్తయింది' },
];

export function OrderStatusTimeline({ order, lang }: { order: OrderItem; lang: Language }) {
  if (order.status === 'rejected' || order.status === 'cancelled') {
    return (
      <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-sm text-red-800 font-medium">
        {getStatusLabel(order.status, lang)}
      </div>
    );
  }

  const stepIndexMap: Record<string, number> = {
    created: 0,
    accepted: 1,
    driver_assigned: 1,
    on_the_way: 2,
    arrived: 3,
    picked_up: order.farmer_confirmed || order.factory_confirmed ? 5 : 4,
    completed: 6,
  };

  const currentIdx = stepIndexMap[order.status] ?? 0;

  return (
    <div className="space-y-2">
      <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2">
        {WORKFLOW_STEPS.map((step, idx) => {
          const done = idx <= currentIdx;
          const isCurrent = idx === currentIdx;
          return (
            <div
              key={step.key}
              className={`px-2.5 py-2 rounded-lg border text-xs transition-colors ${
                done
                  ? isCurrent
                    ? 'bg-emerald-700 border-emerald-700 text-white font-semibold'
                    : 'bg-emerald-50 border-emerald-200 text-emerald-900 font-medium'
                  : 'bg-white border-slate-200 text-slate-400'
              }`}
            >
              <span className="font-mono-num mr-1">{idx + 1}.</span>
              <span>{lang === 'te' ? step.labelTe : step.labelEn}</span>
            </div>
          );
        })}
      </div>
      {order.status === 'picked_up' && (
        <div className="text-xs text-slate-600 flex flex-wrap gap-4 pt-1">
          <span>
            {lang === 'te' ? 'రైతు నిర్ధారణ:' : 'Farmer confirmation:'}{' '}
            <strong className={order.farmer_confirmed ? 'text-emerald-700' : 'text-amber-700'}>
              {order.farmer_confirmed ? (lang === 'te' ? 'పూర్తయింది' : 'Confirmed') : lang === 'te' ? 'వేచి ఉంది' : 'Pending'}
            </strong>
          </span>
          <span aria-hidden="true">·</span>
          <span>
            {lang === 'te' ? 'ఫ్యాక్టరీ నిర్ధారణ:' : 'Factory confirmation:'}{' '}
            <strong className={order.factory_confirmed ? 'text-emerald-700' : 'text-amber-700'}>
              {order.factory_confirmed ? (lang === 'te' ? 'పూర్తయింది' : 'Confirmed') : lang === 'te' ? 'వేచి ఉంది' : 'Pending'}
            </strong>
          </span>
        </div>
      )}
    </div>
  );
}
