import {
  CheckCircle2,
  ClipboardList,
  LayoutDashboard,
  LocateFixed,
  LogOut,
  MapPin,
  Navigation,
  Phone,
  Truck,
  User,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { TRANSLATIONS, type Language } from '../i18n/translations.ts';
import { apiFetch, getWebSocketUrl } from '../lib/api.ts';
import type { AuthUser, OrderItem, TrackingPoint, WasteType } from '../types.ts';
import { LeafletMap, type MapMarker } from './LeafletMap.tsx';
import { getStatusLabel, OrderStatusTimeline } from './OrderStatusTimeline.tsx';

interface FactoryDashboardProps {
  user: AuthUser;
  lang: Language;
  onToggleLang: () => void;
  onLogout: () => void;
  onUserUpdated: (user: AuthUser) => void;
}

type FactoryTab = 'overview' | 'orders' | 'tracking' | 'sales' | 'profile';

export function FactoryDashboard({
  user,
  lang,
  onToggleLang,
  onLogout,
  onUserUpdated,
}: FactoryDashboardProps) {
  const t = TRANSLATIONS[lang];
  const [tab, setTab] = useState<FactoryTab>('orders');
  const [orders, setOrders] = useState<OrderItem[]>([]);
  const [wasteTypes, setWasteTypes] = useState<WasteType[]>([]);
  const [orderFilter, setOrderFilter] = useState<'all' | 'created' | 'active' | 'picked_up'>('all');
  const [loading, setLoading] = useState(true);
  const [actionError, setActionError] = useState<string | null>(null);
  const [pickupNotes, setPickupNotes] = useState<Record<number, string>>({});

  // Live GPS broadcasting & tracking state
  const [trackingOrderId, setTrackingOrderId] = useState<number | null>(null);
  const [liveSharingOrderId, setLiveSharingOrderId] = useState<number | null>(null);
  const [trail, setTrail] = useState<TrackingPoint[]>([]);
  const [gpsError, setGpsError] = useState<string | null>(null);
  const [wsConnected, setWsConnected] = useState(false);

  const watchIdRef = useRef<number | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const lastSentAtRef = useRef<number>(0);

  // Factory Profile edit state
  const fp = user.factoryProfile;
  const [compName, setCompName] = useState(fp?.company_name || '');
  const [ownerName, setOwnerName] = useState(fp?.owner_name || user.name);
  const [phone, setPhone] = useState(fp?.phone || user.phone);
  const [address, setAddress] = useState(fp?.address || '');
  const [district, setDistrict] = useState(fp?.district || '');
  const [stateName, setStateName] = useState(fp?.state || '');
  const [lat, setLat] = useState(fp?.lat ?? 16.5062);
  const [lng, setLng] = useState(fp?.lng ?? 80.648);
  const [acceptedIds, setAcceptedIds] = useState<number[]>(
    fp?.acceptedWasteTypes.map((w) => w.id) || [],
  );
  const [profMsg, setProfMsg] = useState<string | null>(null);
  const [profSaving, setProfSaving] = useState(false);

  const loadData = async () => {
    try {
      const [ordRes, wtRes] = await Promise.all([
        apiFetch<{ orders: OrderItem[] }>('/api/factory/orders'),
        apiFetch<{ wasteTypes: WasteType[] }>('/api/waste-types'),
      ]);
      setOrders(ordRes.orders);
      setWasteTypes(wtRes.wasteTypes);
      const trackable = ordRes.orders.find((o) =>
        ['accepted', 'on_the_way', 'arrived'].includes(o.status),
      );
      if (trackable && !trackingOrderId) {
        setTrackingOrderId(trackable.id);
      }
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to load factory records.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadData();
  }, []);

  const stopGpsWatch = () => {
    if (watchIdRef.current !== null && navigator.geolocation) {
      navigator.geolocation.clearWatch(watchIdRef.current);
      watchIdRef.current = null;
    }
    setLiveSharingOrderId(null);
  };

  useEffect(() => {
    return () => {
      stopGpsWatch();
      if (wsRef.current) {
        wsRef.current.close();
        wsRef.current = null;
      }
    };
  }, []);

  // Load trail + open WebSocket for selected tracking order
  useEffect(() => {
    if (!trackingOrderId) return;

    apiFetch<{ order: OrderItem; trail: TrackingPoint[] }>(`/api/orders/${trackingOrderId}/tracking`)
      .then((res) => {
        setTrail(res.trail);
        setOrders((prev) => prev.map((o) => (o.id === res.order.id ? res.order : o)));
      })
      .catch(() => undefined);

    const ws = new WebSocket(getWebSocketUrl());
    wsRef.current = ws;

    ws.onopen = () => {
      setWsConnected(true);
      ws.send(JSON.stringify({ type: 'subscribe', orderId: trackingOrderId }));
    };
    ws.onclose = () => setWsConnected(false);

    ws.onmessage = (event) => {
      try {
        const msg = JSON.parse(event.data as string) as {
          type?: string;
          orderId?: number;
          status?: OrderItem['status'];
          location?: TrackingPoint;
          order?: OrderItem;
        };
        if (msg.type === 'tracking:update' && msg.orderId === trackingOrderId && msg.location) {
          setTrail((prev) => [...prev, msg.location!]);
          setOrders((prev) =>
            prev.map((o) =>
              o.id === trackingOrderId
                ? { ...o, status: msg.status || o.status, latestLocation: msg.location! }
                : o,
            ),
          );
        } else if (msg.type === 'order:status' && msg.order) {
          setOrders((prev) => prev.map((o) => (o.id === msg.order!.id ? msg.order! : o)));
        }
      } catch {
        // Ignore
      }
    };

    return () => {
      ws.close();
      wsRef.current = null;
      setWsConnected(false);
    };
  }, [trackingOrderId]);

  const sendLocationUpdate = async (orderId: number, pLat: number, pLng: number, accuracy: number | null) => {
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(
        JSON.stringify({
          type: 'pickup:location',
          orderId,
          lat: pLat,
          lng: pLng,
          accuracy,
        }),
      );
      return;
    }

    try {
      const res = await apiFetch<{ ok: boolean; location: TrackingPoint }>(
        `/api/factory/orders/${orderId}/location`,
        {
          method: 'POST',
          body: JSON.stringify({ lat: pLat, lng: pLng, accuracy }),
        },
      );
      setTrail((prev) => [...prev, res.location]);
      setOrders((prev) =>
        prev.map((o) => (o.id === orderId ? { ...o, latestLocation: res.location } : o)),
      );
    } catch (err) {
      setGpsError(err instanceof Error ? err.message : 'Failed to send GPS coordinates.');
    }
  };

  const handleStartLivePickup = async (order: OrderItem) => {
    setActionError(null);
    setGpsError(null);

    if (order.status === 'accepted') {
      try {
        const res = await apiFetch<{ order: OrderItem }>(`/api/factory/orders/${order.id}/status`, {
          method: 'POST',
          body: JSON.stringify({
            status: 'on_the_way',
            pickupNote: pickupNotes[order.id] ?? order.pickup_note,
          }),
        });
        setOrders((prev) => prev.map((o) => (o.id === order.id ? res.order : o)));
      } catch (err) {
        setActionError(err instanceof Error ? err.message : 'Failed to start pickup.');
        return;
      }
    }

    setTrackingOrderId(order.id);
    setTab('tracking');

    if (!navigator.geolocation) {
      setGpsError(t.gpsUnavailable);
      return;
    }

    stopGpsWatch();
    setLiveSharingOrderId(order.id);

    watchIdRef.current = navigator.geolocation.watchPosition(
      (pos) => {
        const now = Date.now();
        if (now - lastSentAtRef.current < 3000) return;
        lastSentAtRef.current = now;
        setGpsError(null);
        void sendLocationUpdate(
          order.id,
          Number(pos.coords.latitude.toFixed(6)),
          Number(pos.coords.longitude.toFixed(6)),
          pos.coords.accuracy ? Math.round(pos.coords.accuracy) : null,
        );
      },
      (geoErr) => {
        if (geoErr.code === geoErr.PERMISSION_DENIED) {
          setGpsError(t.gpsPermissionDenied);
          stopGpsWatch();
        } else {
          setGpsError(t.gpsUnavailable);
        }
      },
      { enableHighAccuracy: true, maximumAge: 3000, timeout: 15000 },
    );
  };

  const handlePickupStatus = async (orderId: number, status: 'arrived' | 'picked_up') => {
    setActionError(null);
    try {
      const res = await apiFetch<{ order: OrderItem }>(`/api/factory/orders/${orderId}/status`, {
        method: 'POST',
        body: JSON.stringify({ status }),
      });
      setOrders((prev) => prev.map((o) => (o.id === orderId ? res.order : o)));
      if (status === 'picked_up' && liveSharingOrderId === orderId) {
        stopGpsWatch();
      }
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Status update failed.');
    }
  };

  const handleOrderAction = async (orderId: number, action: 'accept' | 'reject' | 'factory-confirm') => {
    setActionError(null);
    try {
      const res = await apiFetch<{ order: OrderItem }>(`/api/orders/${orderId}/${action}`, {
        method: 'POST',
        body: action === 'reject' ? JSON.stringify({ reason: 'Rejected by factory' }) : undefined,
      });
      setOrders((prev) => prev.map((o) => (o.id === orderId ? res.order : o)));
      if (action === 'accept') {
        setTrackingOrderId(orderId);
      }
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Action failed.');
    }
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setProfSaving(true);
    setProfMsg(null);
    try {
      const res = await apiFetch<{ user: AuthUser }>('/api/factory/profile', {
        method: 'PUT',
        body: JSON.stringify({
          companyName: compName,
          ownerName,
          phone,
          address,
          district,
          state: stateName,
          lat,
          lng,
          wasteTypeIds: acceptedIds,
        }),
      });
      onUserUpdated(res.user);
      setProfMsg(lang === 'te' ? 'ఫ్యాక్టరీ ప్రొఫైల్ అప్‌డేట్ చేయబడింది.' : 'Factory profile updated.');
    } catch (err) {
      setProfMsg(err instanceof Error ? err.message : 'Failed to save factory profile.');
    } finally {
      setProfSaving(false);
    }
  };

  const incomingCount = orders.filter((o) => o.status === 'created').length;
  const activePickupOrders = orders.filter((o) =>
    ['accepted', 'on_the_way', 'arrived'].includes(o.status),
  );
  const completedSales = orders.filter((o) => o.status === 'completed');

  const filteredOrders = orders.filter((o) => {
    if (orderFilter === 'created') return o.status === 'created';
    if (orderFilter === 'active')
      return ['accepted', 'on_the_way', 'arrived'].includes(o.status);
    if (orderFilter === 'picked_up') return o.status === 'picked_up';
    return o.status !== 'completed';
  });

  const trackableOrders = orders.filter((o) =>
    ['accepted', 'on_the_way', 'arrived', 'picked_up'].includes(o.status),
  );
  const trackedOrder = trackableOrders.find((o) => o.id === trackingOrderId) || trackableOrders[0] || null;

  const trackMarkers: MapMarker[] = [];
  if (trackedOrder) {
    trackMarkers.push({
      id: `fac-${trackedOrder.id}`,
      lat: trackedOrder.factory_lat,
      lng: trackedOrder.factory_lng,
      label: trackedOrder.factory_name,
      kind: 'factory',
    });
    trackMarkers.push({
      id: `frm-${trackedOrder.id}`,
      lat: trackedOrder.pickup_lat,
      lng: trackedOrder.pickup_lng,
      label: `${trackedOrder.farmer_name} (${trackedOrder.village})`,
      kind: 'farmer',
    });
    const latest = trail[trail.length - 1] || trackedOrder.latestLocation;
    if (latest) {
      trackMarkers.push({
        id: `drv-${trackedOrder.id}`,
        lat: latest.lat,
        lng: latest.lng,
        label: `${trackedOrder.factory_name} Pickup`,
        sublabel: trackedOrder.pickup_note || undefined,
        kind: 'driver',
      });
    }
  }

  const navItems: Array<{ key: FactoryTab; label: string; icon: typeof LayoutDashboard }> = [
    { key: 'orders', label: t.navFactoryOrders, icon: ClipboardList },
    { key: 'tracking', label: t.navLiveTracking, icon: MapPin },
    { key: 'sales', label: t.navMySales, icon: CheckCircle2 },
    { key: 'overview', label: t.navOverview, icon: LayoutDashboard },
    { key: 'profile', label: t.navProfile, icon: User },
  ];

  return (
    <div className="min-h-screen bg-[#F8FAF7] flex flex-col">
      <header className="bg-white border-b border-slate-200 px-4 sm:px-6 py-3.5 sticky top-0 z-30">
        <div className="max-w-7xl mx-auto flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <span className="font-display text-lg font-bold text-emerald-900 whitespace-nowrap shrink-0">
              {t.brand}
            </span>
            <span className="text-slate-300" aria-hidden="true">·</span>
            <span className="text-sm text-slate-600 truncate">
              {fp?.company_name || user.name}
            </span>
          </div>
          <div className="flex items-center gap-2.5 shrink-0">
            <button
              type="button"
              onClick={onToggleLang}
              className="min-h-[40px] px-3.5 py-1.5 rounded-lg border border-slate-300 text-xs font-semibold text-slate-800 hover:bg-slate-50 cursor-pointer whitespace-nowrap"
            >
              {t.languageToggle}
            </button>
            <button
              type="button"
              onClick={() => {
                stopGpsWatch();
                onLogout();
              }}
              className="min-h-[40px] px-3.5 py-1.5 rounded-lg border border-slate-300 text-xs font-semibold text-slate-700 hover:bg-slate-50 inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
            >
              <LogOut className="w-3.5 h-3.5" />
              {t.logout}
            </button>
          </div>
        </div>
      </header>

      <div className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 py-6 pb-24 lg:pb-10 flex flex-col lg:flex-row gap-6">
        <aside className="hidden lg:flex lg:w-64 shrink-0 flex-col gap-1">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = tab === item.key;
            return (
              <button
                key={item.key}
                type="button"
                onClick={() => setTab(item.key)}
                className={`min-h-[46px] px-4 py-2.5 rounded-xl flex items-center gap-3 text-sm font-semibold transition-colors cursor-pointer text-left ${
                  active
                    ? 'bg-emerald-700 text-white'
                    : 'text-slate-700 hover:bg-white border border-transparent hover:border-slate-200'
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" />
                <span className="truncate">{item.label}</span>
              </button>
            );
          })}
        </aside>

        <main className="flex-1 min-w-0 space-y-6">
          {actionError && (
            <div className="p-4 rounded-xl bg-red-50 border border-red-200 text-sm text-red-800">
              {actionError}
            </div>
          )}

          {gpsError && (
            <div className="p-4 rounded-xl bg-amber-50 border border-amber-200 text-sm text-amber-900">
              {gpsError}
            </div>
          )}

          {tab === 'overview' && (
            <div className="space-y-6">
              <div className="bg-white border border-slate-200 rounded-2xl p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div>
                  <h1 className="font-display text-2xl font-bold text-slate-900">
                    {fp?.company_name || user.name}
                  </h1>
                  <p className="text-sm text-slate-600 mt-1">
                    {fp?.address}, {fp?.district}, {fp?.state}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setTab('orders')}
                  className="min-h-[48px] px-6 py-3 rounded-xl bg-emerald-700 text-white font-semibold text-sm hover:bg-emerald-800 cursor-pointer shrink-0"
                >
                  {t.navFactoryOrders}
                </button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div className="bg-white border border-slate-200 rounded-2xl p-5">
                  <div className="text-xs font-medium text-slate-500">
                    {lang === 'te' ? 'కొత్త ఆర్డర్లు' : 'New Incoming Orders'}
                  </div>
                  <div className="font-mono-num text-3xl font-bold text-slate-900 mt-2">{incomingCount}</div>
                </div>
                <div className="bg-white border border-slate-200 rounded-2xl p-5">
                  <div className="text-xs font-medium text-slate-500">
                    {lang === 'te' ? 'యాక్టివ్ పికప్‌లు' : 'Active Pickups'}
                  </div>
                  <div className="font-mono-num text-3xl font-bold text-slate-900 mt-2">
                    {activePickupOrders.length}
                  </div>
                </div>
                <div className="bg-white border border-slate-200 rounded-2xl p-5">
                  <div className="text-xs font-medium text-slate-500">{t.navMySales}</div>
                  <div className="font-mono-num text-3xl font-bold text-emerald-800 mt-2">
                    {completedSales.length}
                  </div>
                </div>
              </div>
            </div>
          )}

          {tab === 'orders' && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h2 className="font-display text-xl font-bold text-slate-900">{t.navFactoryOrders}</h2>
                <div className="flex items-center gap-1 p-1 bg-white border border-slate-200 rounded-xl">
                  {([
                    ['all', lang === 'te' ? 'అన్నీ' : 'All Active'],
                    ['created', lang === 'te' ? 'కొత్తవి' : 'New'],
                    ['active', lang === 'te' ? 'ప్రగతిలో' : 'In Progress'],
                    ['picked_up', t.status_picked_up],
                  ] as const).map(([key, label]) => (
                    <button
                      key={key}
                      type="button"
                      onClick={() => setOrderFilter(key)}
                      className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                        orderFilter === key ? 'bg-emerald-700 text-white' : 'text-slate-600 hover:bg-slate-100'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              {loading ? (
                <div className="bg-white border border-slate-200 rounded-2xl p-8 text-center text-slate-500">
                  {t.loading}
                </div>
              ) : filteredOrders.length === 0 ? (
                <div className="bg-white border border-slate-200 rounded-2xl p-8 text-center text-slate-600">
                  {t.noOrdersYet}
                </div>
              ) : (
                filteredOrders.map((order) => (
                  <div key={order.id} className="bg-white border border-slate-200 rounded-2xl p-5 space-y-4">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div>
                        <div className="text-xs text-slate-500 font-mono-num">
                          Order #{order.id} · {order.availability_date}
                        </div>
                        <h3 className="font-display text-lg font-bold text-slate-900">
                          {order.farmer_name} — {order.village}, {order.district}
                        </h3>
                      </div>
                      <span className="text-sm font-semibold text-emerald-800">
                        {getStatusLabel(order.status, lang)}
                      </span>
                    </div>

                    <div className="flex flex-col sm:flex-row gap-4">
                      <img
                        src={order.image_path}
                        alt="Farmer waste"
                        className="w-28 h-28 rounded-xl object-cover border border-slate-200 shrink-0"
                      />
                      <div className="text-sm text-slate-700 space-y-1.5 flex-1">
                        <div>
                          <strong>{lang === 'te' ? order.waste_name_te : order.waste_name_en}</strong> ·{' '}
                          <span className="font-mono-num">{order.quantity} {order.unit}</span> ·{' '}
                          <span className="font-mono-num font-bold text-slate-900">₹{order.farmer_price}</span>
                        </div>
                        <div className="text-slate-600">
                          {order.village}, {order.district}, {order.state}
                        </div>
                        {order.ai_visible_condition && (
                          <div className="text-xs text-slate-600">
                            {t.visualEstimateNote}: {order.ai_visible_condition}
                          </div>
                        )}
                        {order.description && <div className="text-xs text-slate-600">{order.description}</div>}
                        <div className="flex flex-wrap gap-3 pt-1">
                          <a
                            href={`tel:${order.farmer_phone}`}
                            className="inline-flex items-center gap-1.5 text-emerald-700 font-semibold"
                          >
                            <Phone className="w-3.5 h-3.5" />
                            {order.farmer_phone}
                          </a>
                          <a
                            href={`https://www.google.com/maps/dir/?api=1&destination=${order.pickup_lat},${order.pickup_lng}`}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 text-slate-700 hover:text-slate-950 font-medium"
                          >
                            <Navigation className="w-3.5 h-3.5" />
                            {t.openDirections}
                          </a>
                        </div>
                      </div>
                    </div>

                    <OrderStatusTimeline order={order} lang={lang} />

                    <div className="flex flex-wrap items-center gap-3 pt-2 border-t border-slate-100">
                      {order.status === 'created' && (
                        <>
                          <button
                            type="button"
                            onClick={() => handleOrderAction(order.id, 'accept')}
                            className="min-h-[44px] px-5 py-2.5 rounded-xl bg-emerald-700 text-white font-semibold text-sm hover:bg-emerald-800 cursor-pointer"
                          >
                            {t.acceptOrder}
                          </button>
                          <button
                            type="button"
                            onClick={() => handleOrderAction(order.id, 'reject')}
                            className="min-h-[44px] px-5 py-2.5 rounded-xl border border-red-300 text-red-700 font-semibold text-sm hover:bg-red-50 cursor-pointer"
                          >
                            {t.rejectOrder}
                          </button>
                        </>
                      )}

                      {order.status === 'accepted' && (
                        <div className="flex flex-wrap items-center gap-2.5 w-full sm:w-auto">
                          <input
                            type="text"
                            placeholder={t.pickupNotePlaceholder}
                            value={pickupNotes[order.id] ?? ''}
                            onChange={(e) =>
                              setPickupNotes((prev) => ({ ...prev, [order.id]: e.target.value }))
                            }
                            className="min-h-[44px] px-3.5 py-2 rounded-xl border border-slate-300 text-sm flex-1 sm:w-64"
                          />
                          <button
                            type="button"
                            onClick={() => handleStartLivePickup(order)}
                            className="min-h-[44px] px-5 py-2.5 rounded-xl bg-emerald-700 text-white text-sm font-semibold hover:bg-emerald-800 cursor-pointer inline-flex items-center gap-2"
                          >
                            <Truck className="w-4 h-4" />
                            {t.startTripTracking}
                          </button>
                        </div>
                      )}

                      {['on_the_way', 'arrived'].includes(order.status) && (
                        <button
                          type="button"
                          onClick={() => {
                            setTrackingOrderId(order.id);
                            setTab('tracking');
                          }}
                          className="min-h-[44px] px-4 py-2 rounded-xl border border-emerald-700 text-emerald-800 text-sm font-semibold hover:bg-emerald-50 cursor-pointer inline-flex items-center gap-1.5"
                        >
                          <MapPin className="w-4 h-4" />
                          {t.navLiveTracking}
                        </button>
                      )}

                      {order.status === 'picked_up' && (
                        <>
                          {order.factory_confirmed === 0 ? (
                            <button
                              type="button"
                              onClick={() => handleOrderAction(order.id, 'factory-confirm')}
                              className="min-h-[44px] px-5 py-2.5 rounded-xl bg-emerald-700 text-white text-sm font-semibold hover:bg-emerald-800 cursor-pointer"
                            >
                              {t.confirmFactorySale}
                            </button>
                          ) : (
                            <span className="text-sm font-medium text-amber-800">{t.waitingOtherConfirm}</span>
                          )}
                        </>
                      )}
                    </div>
                  </div>
                ))
              )}
            </div>
          )}

          {tab === 'tracking' && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h2 className="font-display text-xl font-bold text-slate-900">{t.navLiveTracking}</h2>
                {trackableOrders.length > 0 && (
                  <select
                    value={trackedOrder?.id ?? ''}
                    onChange={(e) => setTrackingOrderId(Number(e.target.value))}
                    className="min-h-[44px] px-3.5 py-2 rounded-xl border border-slate-300 bg-white text-sm"
                  >
                    {trackableOrders.map((o) => (
                      <option key={o.id} value={o.id}>
                        Order #{o.id} — {o.farmer_name} ({o.village})
                      </option>
                    ))}
                  </select>
                )}
              </div>

              {!trackedOrder ? (
                <div className="bg-white border border-slate-200 rounded-2xl p-8 text-center text-slate-600">
                  {lang === 'te'
                    ? 'లైవ్ ట్రాకింగ్ కోసం ముందుగా ఆర్డర్‌ను అంగీకరించండి.'
                    : 'No accepted pickup orders yet. Accept a farmer order first to start live GPS tracking.'}
                </div>
              ) : (
                <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
                  <div className="lg:col-span-4 bg-white border border-slate-200 rounded-2xl p-5 space-y-3.5 text-sm">
                    <div className="text-xs font-mono-num text-slate-500">Order #{trackedOrder.id}</div>
                    <div className="font-display text-lg font-bold text-slate-900">
                      {trackedOrder.farmer_name}
                    </div>
                    <div className="text-slate-600">
                      {trackedOrder.village}, {trackedOrder.district}, {trackedOrder.state}
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <a
                        href={`tel:${trackedOrder.farmer_phone}`}
                        className="min-h-[40px] px-3 py-1.5 rounded-lg border border-slate-300 text-xs font-semibold text-slate-800 inline-flex items-center gap-1.5"
                      >
                        <Phone className="w-3.5 h-3.5" />
                        {trackedOrder.farmer_phone}
                      </a>
                      <a
                        href={`https://www.google.com/maps/dir/?api=1&destination=${trackedOrder.pickup_lat},${trackedOrder.pickup_lng}`}
                        target="_blank"
                        rel="noreferrer"
                        className="min-h-[40px] px-3 py-1.5 rounded-lg border border-emerald-700 text-xs font-semibold text-emerald-800 inline-flex items-center gap-1.5"
                      >
                        <Navigation className="w-3.5 h-3.5" />
                        {t.openDirections}
                      </a>
                    </div>

                    <div className="pt-2 border-t border-slate-100 space-y-1">
                      <div>
                        <span className="text-slate-500">Status:</span>{' '}
                        <strong className="text-emerald-800">{getStatusLabel(trackedOrder.status, lang)}</strong>
                      </div>
                      <div>
                        <span className="text-slate-500">{t.quantity}:</span>{' '}
                        <strong className="font-mono-num">{trackedOrder.quantity} {trackedOrder.unit}</strong>
                      </div>
                      {trackedOrder.pickup_note && (
                        <div className="text-xs text-slate-600">{trackedOrder.pickup_note}</div>
                      )}
                    </div>

                    {['accepted', 'on_the_way', 'arrived'].includes(trackedOrder.status) && (
                      <div className="space-y-2 pt-2 border-t border-slate-100">
                        {liveSharingOrderId !== trackedOrder.id ? (
                          <button
                            type="button"
                            onClick={() => handleStartLivePickup(trackedOrder)}
                            className="w-full min-h-[48px] px-4 py-2.5 rounded-xl bg-emerald-700 text-white font-semibold text-sm hover:bg-emerald-800 cursor-pointer"
                          >
                            {t.startTripTracking}
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={stopGpsWatch}
                            className="w-full min-h-[44px] px-4 py-2 rounded-xl bg-amber-600 text-white font-semibold text-sm hover:bg-amber-700 cursor-pointer"
                          >
                            {t.stopTracking}
                          </button>
                        )}

                        {trackedOrder.status === 'on_the_way' && (
                          <button
                            type="button"
                            onClick={() => handlePickupStatus(trackedOrder.id, 'arrived')}
                            className="w-full min-h-[44px] px-4 py-2 rounded-xl bg-slate-900 text-white font-semibold text-sm hover:bg-slate-800 cursor-pointer"
                          >
                            {t.markArrived}
                          </button>
                        )}

                        {['on_the_way', 'arrived'].includes(trackedOrder.status) && (
                          <button
                            type="button"
                            onClick={() => handlePickupStatus(trackedOrder.id, 'picked_up')}
                            className="w-full min-h-[44px] px-4 py-2 rounded-xl bg-emerald-800 text-white font-semibold text-sm hover:bg-emerald-900 cursor-pointer"
                          >
                            {t.markPickedUp}
                          </button>
                        )}
                      </div>
                    )}

                    <div className="pt-2 border-t border-slate-100">
                      {(() => {
                        const latest = trail[trail.length - 1] || trackedOrder.latestLocation;
                        if (!latest) {
                          return (
                            <p className="text-xs text-slate-500">
                              {lang === 'te'
                                ? 'లైవ్ GPS ప్రారంభించిన తర్వాత రియల్-టైమ్ లొకేషన్ ఇక్కడ కనిపిస్తుంది.'
                                : 'Tap Start Live Pickup & GPS to broadcast real-time GPS coordinates to the farmer.'}
                            </p>
                          );
                        }
                        return (
                          <div className="space-y-1 text-xs">
                            <div className="font-semibold text-emerald-800">
                              {t.lastUpdated} ({wsConnected ? 'WebSocket Live' : 'Synced'})
                            </div>
                            <div className="font-mono-num text-slate-700">
                              {latest.lat.toFixed(6)}, {latest.lng.toFixed(6)}
                            </div>
                            <div className="font-mono-num text-slate-500">
                              {new Date(latest.recorded_at).toLocaleString()}
                            </div>
                            {liveSharingOrderId === trackedOrder.id && (
                              <div className="text-emerald-800 pt-1">{t.gpsBrowserNote}</div>
                            )}
                          </div>
                        );
                      })()}
                    </div>
                  </div>

                  <div className="lg:col-span-8 space-y-4">
                    <LeafletMap
                      center={[trackedOrder.pickup_lat, trackedOrder.pickup_lng]}
                      zoom={10}
                      heightClass="h-96"
                      markers={trackMarkers}
                      polyline={trail.map((p) => [p.lat, p.lng])}
                    />
                    <div className="bg-white border border-slate-200 rounded-2xl p-4">
                      <OrderStatusTimeline order={trackedOrder} lang={lang} />
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}

          {tab === 'sales' && (
            <div className="space-y-4">
              <h2 className="font-display text-xl font-bold text-slate-900">{t.navMySales}</h2>
              {completedSales.length === 0 ? (
                <div className="bg-white border border-slate-200 rounded-2xl p-8 text-center text-slate-600">
                  {t.noSalesYet}
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {completedSales.map((order) => (
                    <div key={order.id} className="bg-white border border-slate-200 rounded-2xl p-5 space-y-2">
                      <div className="flex justify-between text-xs text-slate-500">
                        <span className="font-mono-num">Order #{order.id}</span>
                        <span className="font-semibold text-emerald-800">{t.status_completed}</span>
                      </div>
                      <div className="font-bold text-slate-900">
                        {order.farmer_name} ({order.village}, {order.district})
                      </div>
                      <div className="text-sm text-slate-700 font-mono-num">
                        {lang === 'te' ? order.waste_name_te : order.waste_name_en} · {order.quantity} {order.unit} · ₹{order.farmer_price}
                      </div>
                      <div className="text-xs text-emerald-800">{t.bothConfirmedComplete}</div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {tab === 'profile' && (
            <div className="bg-white border border-slate-200 rounded-2xl p-6 max-w-3xl space-y-4">
              <h2 className="font-display text-xl font-bold text-slate-900">{t.navProfile}</h2>
              {profMsg && (
                <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-sm text-emerald-900">
                  {profMsg}
                </div>
              )}
              <form onSubmit={handleSaveProfile} className="space-y-4">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-sm font-medium text-slate-700 mb-1">{t.companyName}</label>
                    <input
                      type="text"
                      required
                      value={compName}
                      onChange={(e) => setCompName(e.target.value)}
                      className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-slate-300"
                    />
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-slate-700 mb-1">{t.ownerName}</label>
                    <input
                      type="text"
                      required
                      value={ownerName}
                      onChange={(e) => setOwnerName(e.target.value)}
                      className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-slate-300"
                    />
                  </div>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                  <div>
                    <label className="block text-sm font-medium text-slate-700 mb-1">{t.phone}</label>
                    <input
                      type="tel"
                      required
                      value={phone}
                      onChange={(e) => setPhone(e.target.value)}
                      className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-slate-300 font-mono-num"
                    />
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-slate-700 mb-1">{t.district}</label>
                    <input
                      type="text"
                      required
                      value={district}
                      onChange={(e) => setDistrict(e.target.value)}
                      className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-slate-300"
                    />
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-slate-700 mb-1">{t.state}</label>
                    <input
                      type="text"
                      required
                      value={stateName}
                      onChange={(e) => setStateName(e.target.value)}
                      className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-slate-300"
                    />
                  </div>
                </div>
                <div>
                  <label className="block text-sm font-medium text-slate-700 mb-1">{t.address}</label>
                  <input
                    type="text"
                    required
                    value={address}
                    onChange={(e) => setAddress(e.target.value)}
                    className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-slate-300"
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-slate-700 mb-2">{t.acceptedWastes}</label>
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                    {wasteTypes.map((wt) => (
                      <label
                        key={wt.id}
                        className="flex items-center gap-2 min-h-[44px] px-3 py-2 rounded-xl border border-slate-200 text-sm cursor-pointer"
                      >
                        <input
                          type="checkbox"
                          checked={acceptedIds.includes(wt.id)}
                          onChange={() =>
                            setAcceptedIds((prev) =>
                              prev.includes(wt.id) ? prev.filter((x) => x !== wt.id) : [...prev, wt.id],
                            )
                          }
                          className="w-4 h-4 accent-emerald-700"
                        />
                        <span>{lang === 'te' ? wt.name_te : wt.name_en}</span>
                      </label>
                    ))}
                  </div>
                </div>
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <label className="text-sm font-medium text-slate-700">{t.mapPinLabel}</label>
                    <button
                      type="button"
                      onClick={() => {
                        navigator.geolocation?.getCurrentPosition((pos) => {
                          setLat(Number(pos.coords.latitude.toFixed(6)));
                          setLng(Number(pos.coords.longitude.toFixed(6)));
                        });
                      }}
                      className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-700 cursor-pointer"
                    >
                      <LocateFixed className="w-3.5 h-3.5" />
                      {t.useCurrentGps}
                    </button>
                  </div>
                  <LeafletMap
                    center={[lat, lng]}
                    zoom={10}
                    heightClass="h-52"
                    selectable
                    markers={[{ id: 'fp-pin', lat, lng, label: compName || 'Factory', kind: 'factory' }]}
                    onSelectLocation={(newLat, newLng) => {
                      setLat(newLat);
                      setLng(newLng);
                    }}
                  />
                </div>
                <button
                  type="submit"
                  disabled={profSaving}
                  className="min-h-[48px] px-6 py-3 rounded-xl bg-emerald-700 text-white font-semibold text-sm hover:bg-emerald-800 cursor-pointer"
                >
                  {profSaving ? t.loading : t.saveChanges}
                </button>
              </form>
            </div>
          )}
        </main>
      </div>

      {/* Mobile Bottom Nav */}
      <nav className="lg:hidden fixed bottom-0 left-0 right-0 z-40 bg-white/95 backdrop-blur-md border-t border-slate-200 grid grid-cols-5 h-16">
        {navItems.map((item) => {
          const Icon = item.icon;
          const active = tab === item.key;
          return (
            <button
              key={item.key}
              type="button"
              onClick={() => setTab(item.key)}
              className={`flex flex-col items-center justify-center gap-0.5 text-[10px] font-semibold cursor-pointer ${
                active ? 'text-emerald-700' : 'text-slate-500'
              }`}
            >
              <Icon className="w-4 h-4" />
              <span className="truncate max-w-[68px]">{item.label}</span>
            </button>
          );
        })}
      </nav>
    </div>
  );
}
