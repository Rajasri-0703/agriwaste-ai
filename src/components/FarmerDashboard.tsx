import {
  Camera,
  CheckCircle2,
  ClipboardList,
  Factory,
  LayoutDashboard,
  LocateFixed,
  LogOut,
  MapPin,
  Navigation,
  Phone,
  Sparkles,
  User,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { TRANSLATIONS, type Language } from '../i18n/translations.ts';
import { apiFetch, getInMemoryToken, getWebSocketUrl } from '../lib/api.ts';
import type {
  AiIdentifyResponse,
  AuthUser,
  FactoryProfile,
  OrderItem,
  TrackingPoint,
  WasteListing,
  WasteType,
} from '../types.ts';
import { CameraCapture } from './CameraCapture.tsx';
import { LeafletMap, type MapMarker } from './LeafletMap.tsx';
import { getStatusLabel, OrderStatusTimeline } from './OrderStatusTimeline.tsx';

interface FarmerDashboardProps {
  user: AuthUser;
  lang: Language;
  onToggleLang: () => void;
  onLogout: () => void;
  onUserUpdated: (user: AuthUser) => void;
}

type FarmerTab = 'overview' | 'scan' | 'listings' | 'orders' | 'sales' | 'profile';

export function FarmerDashboard({
  user,
  lang,
  onToggleLang,
  onLogout,
  onUserUpdated,
}: FarmerDashboardProps) {
  const t = TRANSLATIONS[lang];
  const [tab, setTab] = useState<FarmerTab>('scan');
  const [wasteTypes, setWasteTypes] = useState<WasteType[]>([]);
  const [factories, setFactories] = useState<FactoryProfile[]>([]);
  const [listings, setListings] = useState<WasteListing[]>([]);
  const [orders, setOrders] = useState<OrderItem[]>([]);
  const [orderTrails, setOrderTrails] = useState<Record<number, TrackingPoint[]>>({});
  const [loadingData, setLoadingData] = useState(true);

  // Scan & Sell state
  const [previewDataUrl, setPreviewDataUrl] = useState<string | null>(null);
  const [capturedMimeType, setCapturedMimeType] = useState<string>('image/jpeg');
  const [uploadedImagePath, setUploadedImagePath] = useState<string | null>(null);
  const [identifying, setIdentifying] = useState(false);
  const [aiResult, setAiResult] = useState<AiIdentifyResponse | null>(null);
  const [aiWarning, setAiWarning] = useState<string | null>(null);

  const [selectedWasteSlug, setSelectedWasteSlug] = useState<string>('paddy_straw');
  const [selectedFactoryId, setSelectedFactoryId] = useState<number | null>(null);
  const [quantity, setQuantity] = useState<string>('');
  const [unit, setUnit] = useState<string>('tons');
  const [farmerPrice, setFarmerPrice] = useState<string>('');
  const [village, setVillage] = useState<string>(user.farmerProfile?.village || '');
  const [district, setDistrict] = useState<string>(user.farmerProfile?.district || '');
  const [stateName, setStateName] = useState<string>(user.farmerProfile?.state || '');
  const [pickupLat, setPickupLat] = useState<number>(user.farmerProfile?.lat ?? 16.5062);
  const [pickupLng, setPickupLng] = useState<number>(user.farmerProfile?.lng ?? 80.648);
  const [hasPickupPin, setHasPickupPin] = useState<boolean>(
    user.farmerProfile?.lat !== null && user.farmerProfile?.lat !== undefined,
  );
  const [availabilityDate, setAvailabilityDate] = useState<string>(
    new Date().toISOString().slice(0, 10),
  );
  const [description, setDescription] = useState<string>('');
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [formSuccess, setFormSuccess] = useState<string | null>(null);

  // Profile edit state
  const [profName, setProfName] = useState(user.name);
  const [profVillage, setProfVillage] = useState(user.farmerProfile?.village || '');
  const [profDistrict, setProfDistrict] = useState(user.farmerProfile?.district || '');
  const [profState, setProfState] = useState(user.farmerProfile?.state || '');
  const [profLat, setProfLat] = useState<number>(user.farmerProfile?.lat ?? 16.5062);
  const [profLng, setProfLng] = useState<number>(user.farmerProfile?.lng ?? 80.648);
  const [profSaving, setProfSaving] = useState(false);
  const [profMessage, setProfMessage] = useState<string | null>(null);

  const wsRef = useRef<WebSocket | null>(null);

  const loadAll = async () => {
    try {
      const [wtRes, listRes, ordRes] = await Promise.all([
        apiFetch<{ wasteTypes: WasteType[] }>('/api/waste-types'),
        apiFetch<{ listings: WasteListing[] }>('/api/farmer/listings'),
        apiFetch<{ orders: OrderItem[] }>('/api/farmer/orders'),
      ]);
      setWasteTypes(wtRes.wasteTypes);
      setListings(listRes.listings);
      setOrders(ordRes.orders);

      // Load GPS trail for active orders
      const activeOrders = ordRes.orders.filter((o) =>
        ['accepted', 'on_the_way', 'arrived'].includes(o.status),
      );
      for (const ord of activeOrders) {
        apiFetch<{ trail: TrackingPoint[] }>(`/api/orders/${ord.id}/tracking`)
          .then((tr) => {
            setOrderTrails((prev) => ({ ...prev, [ord.id]: tr.trail }));
          })
          .catch(() => undefined);
      }
    } catch {
      // Handled per view
    } finally {
      setLoadingData(false);
    }
  };

  useEffect(() => {
    void loadAll();
  }, []);

  useEffect(() => {
    apiFetch<{ factories: FactoryProfile[] }>(
      `/api/factories?wasteTypeSlug=${encodeURIComponent(selectedWasteSlug)}`,
    )
      .then((res) => {
        setFactories(res.factories);
        setSelectedFactoryId((prev) =>
          res.factories.some((f) => f.id === prev) ? prev : res.factories[0]?.id ?? null,
        );
      })
      .catch(() => setFactories([]));
  }, [selectedWasteSlug]);

  // Subscribe to real-time WebSocket tracking & order updates
  useEffect(() => {
    const activeIds = orders
      .filter((o) => !['completed', 'rejected', 'cancelled'].includes(o.status))
      .map((o) => o.id);
    if (activeIds.length === 0) return;

    const ws = new WebSocket(getWebSocketUrl());
    wsRef.current = ws;

    ws.onopen = () => {
      for (const orderId of activeIds) {
        ws.send(JSON.stringify({ type: 'subscribe', orderId }));
      }
    };

    ws.onmessage = (event) => {
      try {
        const msg = JSON.parse(event.data as string) as {
          type?: string;
          orderId?: number;
          order?: OrderItem;
          status?: OrderItem['status'];
          location?: TrackingPoint;
        };
        if (msg.type === 'order:status' && msg.order) {
          setOrders((prev) => prev.map((o) => (o.id === msg.order!.id ? msg.order! : o)));
        } else if (msg.type === 'tracking:update' && msg.orderId && msg.location) {
          setOrders((prev) =>
            prev.map((o) =>
              o.id === msg.orderId
                ? { ...o, status: msg.status || o.status, latestLocation: msg.location! }
                : o,
            ),
          );
          setOrderTrails((prev) => ({
            ...prev,
            [msg.orderId!]: [...(prev[msg.orderId!] || []), msg.location!],
          }));
        }
      } catch {
        // Ignore malformed frame
      }
    };

    return () => {
      ws.close();
      wsRef.current = null;
    };
  }, [orders.map((o) => `${o.id}:${o.status}`).join(',')]);

  const runAiScan = async (imageData: string, mimeType: string) => {
    setIdentifying(true);
    setAiWarning(null);
    setAiResult(null);
    try {
      const headers = new Headers({ 'Content-Type': 'application/json' });
      const token = getInMemoryToken();
      if (token) {
        headers.set('Authorization', `Bearer ${token}`);
      }
      const res = await fetch('/api/ai/identify', {
        method: 'POST',
        headers,
        credentials: 'include',
        body: JSON.stringify({ imageData, mimeType }),
      });
      const data = (await res.json()) as AiIdentifyResponse;
      if (data.imagePath) {
        setUploadedImagePath(data.imagePath);
      }
      if (!res.ok || !data.configured) {
        setAiWarning(
          data.error || 'AI service is not configured. Please select the waste type manually.',
        );
        return;
      }
      setAiResult(data);
      if (data.wasteTypeSlug && wasteTypes.some((wt) => wt.slug === data.wasteTypeSlug)) {
        setSelectedWasteSlug(data.wasteTypeSlug);
      }
    } catch {
      setAiWarning('AI service is unavailable right now. Please select the waste type manually.');
    } finally {
      setIdentifying(false);
    }
  };

  // Automatically scan photo as soon as Farmer captures or uploads it
  const handleCapture = (dataUrl: string, mimeType: string) => {
    setPreviewDataUrl(dataUrl);
    setCapturedMimeType(mimeType);
    setUploadedImagePath(null);
    void runAiScan(dataUrl, mimeType);
  };

  const handleGetPickupGps = () => {
    setFormError(null);
    if (!navigator.geolocation) {
      setFormError(t.gpsUnavailable);
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setPickupLat(Number(pos.coords.latitude.toFixed(6)));
        setPickupLng(Number(pos.coords.longitude.toFixed(6)));
        setHasPickupPin(true);
      },
      (err) => {
        setFormError(err.code === err.PERMISSION_DENIED ? t.gpsPermissionDenied : t.gpsUnavailable);
      },
      { enableHighAccuracy: true, timeout: 10000 },
    );
  };

  const ensureImagePath = async (): Promise<string> => {
    if (uploadedImagePath) return uploadedImagePath;
    if (!previewDataUrl) {
      throw new Error(lang === 'te' ? 'వ్యర్థం ఫోటో అవసరం.' : 'Please capture or upload a waste photo.');
    }
    const res = await apiFetch<{ imagePath: string }>('/api/upload-image', {
      method: 'POST',
      body: JSON.stringify({ imageData: previewDataUrl, mimeType: capturedMimeType }),
    });
    setUploadedImagePath(res.imagePath);
    return res.imagePath;
  };

  const handleSubmitOrderOrListing = async (target: 'order' | 'listing') => {
    setFormError(null);
    setFormSuccess(null);
    setSubmitting(true);
    try {
      if (!hasPickupPin) {
        throw new Error(t.clickMapHint);
      }
      const imagePath = await ensureImagePath();
      const conditionText = aiResult
        ? `${aiResult.visibleCondition}${aiResult.visibleContamination ? ` · ${aiResult.visibleContamination}` : ''}`
        : '';

      if (target === 'listing') {
        const res = await apiFetch<{ listing: WasteListing }>('/api/farmer/listings', {
          method: 'POST',
          body: JSON.stringify({
            wasteTypeSlug: selectedWasteSlug,
            imagePath,
            aiIdentifiedType: aiResult?.wasteTypeName || '',
            aiVisibleCondition: conditionText,
            quantity: Number(quantity),
            unit,
            expectedPrice: Number(farmerPrice),
            village,
            district,
            state: stateName,
            lat: pickupLat,
            lng: pickupLng,
            availabilityDate,
            description,
          }),
        });
        setListings((prev) => [res.listing, ...prev]);
        setFormSuccess(lang === 'te' ? 'వ్యర్థం లిస్టింగ్ సేవ్ చేయబడింది.' : 'Waste listing saved.');
      } else {
        if (!selectedFactoryId) {
          throw new Error(t.noFactoriesForWaste);
        }
        const res = await apiFetch<{ order: OrderItem }>('/api/farmer/orders', {
          method: 'POST',
          body: JSON.stringify({
            factoryId: selectedFactoryId,
            wasteTypeSlug: selectedWasteSlug,
            imagePath,
            aiVisibleCondition: conditionText,
            quantity: Number(quantity),
            unit,
            farmerPrice: Number(farmerPrice),
            village,
            district,
            state: stateName,
            pickupLat,
            pickupLng,
            availabilityDate,
            description,
          }),
        });
        setOrders((prev) => [res.order, ...prev]);
        setFormSuccess(lang === 'te' ? 'ఫ్యాక్టరీకి ఆర్డర్ పంపబడింది!' : 'Order sent to factory successfully.');
        setQuantity('');
        setFarmerPrice('');
        setDescription('');
        setPreviewDataUrl(null);
        setUploadedImagePath(null);
        setAiResult(null);
        setTab('orders');
      }
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Submission failed.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleFarmerConfirm = async (orderId: number) => {
    try {
      const res = await apiFetch<{ order: OrderItem }>(`/api/orders/${orderId}/farmer-confirm`, {
        method: 'POST',
      });
      setOrders((prev) => prev.map((o) => (o.id === orderId ? res.order : o)));
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Confirmation failed.');
    }
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setProfSaving(true);
    setProfMessage(null);
    try {
      const res = await apiFetch<{ user: AuthUser }>('/api/farmer/profile', {
        method: 'PUT',
        body: JSON.stringify({
          name: profName,
          village: profVillage,
          district: profDistrict,
          state: profState,
          lat: profLat,
          lng: profLng,
        }),
      });
      onUserUpdated(res.user);
      setVillage(profVillage);
      setDistrict(profDistrict);
      setStateName(profState);
      setPickupLat(profLat);
      setPickupLng(profLng);
      setHasPickupPin(true);
      setProfMessage(lang === 'te' ? 'ప్రొఫైల్ సేవ్ చేయబడింది.' : 'Profile updated.');
    } catch (err) {
      setProfMessage(err instanceof Error ? err.message : 'Failed to update profile.');
    } finally {
      setProfSaving(false);
    }
  };

  const activeOrders = orders.filter((o) => o.status !== 'completed');
  const completedSales = orders.filter((o) => o.status === 'completed');

  const factoryMarkers: MapMarker[] = factories.map((f) => ({
    id: `f-${f.id}`,
    lat: f.lat,
    lng: f.lng,
    label: f.company_name,
    sublabel: `${f.address}, ${f.district} · ${f.phone}`,
    kind: 'factory',
  }));

  const navItems: Array<{ key: FarmerTab; label: string; icon: typeof LayoutDashboard }> = [
    { key: 'scan', label: t.navScanAdd, icon: Camera },
    { key: 'orders', label: t.navMyOrders, icon: ClipboardList },
    { key: 'listings', label: t.navListingsFactories, icon: Factory },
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
              {t.roleFarmer}: {user.name}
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
              onClick={onLogout}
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
          {tab === 'overview' && (
            <div className="space-y-6">
              <div className="bg-white border border-slate-200 rounded-2xl p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div>
                  <h1 className="font-display text-2xl font-bold text-slate-900">
                    {lang === 'te' ? `నమస్కారం, ${user.name}` : `Welcome, ${user.name}`}
                  </h1>
                  <p className="text-sm text-slate-600 mt-1">
                    {user.farmerProfile?.village
                      ? `${user.farmerProfile.village}, ${user.farmerProfile.district}`
                      : lang === 'te'
                        ? 'కెమెరాతో పంట వ్యర్థాన్ని స్కాన్ చేసి వెంటనే ఫ్యాక్టరీ ఫోన్ నంబర్ మరియు చిరునామా పొందండి.'
                        : 'Scan crop waste with your camera to immediately view matching factories, call them directly, and track pickups.'}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setTab('scan')}
                  className="min-h-[48px] px-6 py-3 rounded-xl bg-emerald-700 text-white font-semibold text-sm hover:bg-emerald-800 transition-colors cursor-pointer inline-flex items-center gap-2 shrink-0"
                >
                  <Camera className="w-4 h-4" />
                  {t.navScanAdd}
                </button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div className="bg-white border border-slate-200 rounded-2xl p-5">
                  <div className="text-xs font-medium text-slate-500">{t.navListingsFactories}</div>
                  <div className="font-mono-num text-3xl font-bold text-slate-900 mt-2">{listings.length}</div>
                </div>
                <div className="bg-white border border-slate-200 rounded-2xl p-5">
                  <div className="text-xs font-medium text-slate-500">{t.navMyOrders}</div>
                  <div className="font-mono-num text-3xl font-bold text-slate-900 mt-2">{activeOrders.length}</div>
                </div>
                <div className="bg-white border border-slate-200 rounded-2xl p-5">
                  <div className="text-xs font-medium text-slate-500">{t.navMySales}</div>
                  <div className="font-mono-num text-3xl font-bold text-emerald-800 mt-2">{completedSales.length}</div>
                </div>
              </div>
            </div>
          )}

          {tab === 'scan' && (
            <div className="space-y-6">
              <div className="bg-white border border-slate-200 rounded-2xl p-6 space-y-5">
                <div>
                  <h2 className="font-display text-xl font-bold text-slate-900">{t.navScanAdd}</h2>
                  <p className="text-sm text-slate-600 mt-1">
                    {lang === 'te'
                      ? 'కెమెరాతో పంట వ్యర్థం ఫోటో తీయగానే AI రకాన్ని గుర్తించి, ఆ పంటను కొనుగోలు చేసే ఫ్యాక్టరీ పేరు, చిరునామా మరియు ఫోన్ నంబర్ వెంటనే చూపిస్తుంది.'
                      : 'Take or upload a waste photo — AI immediately identifies the crop waste and shows matching registered factories with their address and phone number so you can call directly.'}
                  </p>
                </div>

                <CameraCapture
                  previewDataUrl={previewDataUrl}
                  onCapture={handleCapture}
                  labels={{
                    openCamera: t.openCamera,
                    capturePhoto: t.capturePhoto,
                    closeCamera: t.closeCamera,
                    mobileCameraBtn: t.mobileCameraBtn,
                    uploadPhoto: t.uploadPhoto,
                  }}
                />

                {identifying && (
                  <div className="p-4 rounded-xl bg-emerald-50 border border-emerald-200 text-sm font-semibold text-emerald-900">
                    {t.identifying}
                  </div>
                )}

                {previewDataUrl && !identifying && (
                  <button
                    type="button"
                    onClick={() => runAiScan(previewDataUrl, capturedMimeType)}
                    className="min-h-[44px] px-4 py-2 rounded-xl border border-slate-300 bg-white text-slate-800 font-semibold text-sm hover:bg-slate-50 cursor-pointer inline-flex items-center gap-2"
                  >
                    <Sparkles className="w-4 h-4" />
                    {t.identifyWasteBtn}
                  </button>
                )}

                {aiWarning && (
                  <div className="p-4 rounded-xl bg-amber-50 border border-amber-200 text-sm text-amber-900">
                    {aiWarning}
                  </div>
                )}

                {aiResult && aiResult.configured && (
                  <div className="p-4 rounded-xl bg-emerald-50 border border-emerald-200 space-y-1.5 text-sm">
                    <div className="font-semibold text-emerald-950">
                      {aiResult.wasteTypeName}
                      {!aiResult.isAgriculturalWaste && (
                        <span className="text-amber-800 ml-2">
                          ({lang === 'te' ? 'పంట వ్యర్థంగా కనిపించడం లేదు' : 'May not be crop residue'})
                        </span>
                      )}
                    </div>
                    <div className="text-emerald-900">
                      {aiResult.visibleCondition} · {aiResult.visibleContamination}
                    </div>
                    <div className="text-xs font-semibold text-emerald-800 pt-1">
                      {t.visualEstimateNote}
                    </div>
                  </div>
                )}

                <div>
                  <label className="block text-sm font-medium text-slate-700 mb-1.5">{t.selectWasteManual}</label>
                  <select
                    value={selectedWasteSlug}
                    onChange={(e) => setSelectedWasteSlug(e.target.value)}
                    className="w-full sm:w-80 min-h-[44px] px-3.5 py-2.5 rounded-xl border border-slate-300 bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-600"
                  >
                    {wasteTypes.map((wt) => (
                      <option key={wt.id} value={wt.slug}>
                        {lang === 'te' ? wt.name_te : wt.name_en}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {/* Matching Registered Factories — Prominent Name, Address & Direct Call */}
              <div className="bg-white border border-slate-200 rounded-2xl p-6 space-y-4">
                <h3 className="font-display text-lg font-bold text-slate-900">{t.registeredFactoriesTitle}</h3>
                {factories.length === 0 ? (
                  <div className="p-5 rounded-xl bg-slate-50 border border-slate-200 text-sm text-slate-600">
                    {t.noFactoriesForWaste}
                  </div>
                ) : (
                  <div className="space-y-4">
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      {factories.map((factory) => {
                        const isSelected = selectedFactoryId === factory.id;
                        return (
                          <div
                            key={factory.id}
                            className={`p-5 rounded-xl border transition-colors space-y-3 ${
                              isSelected ? 'border-emerald-700 bg-emerald-50/40' : 'border-slate-200 bg-white'
                            }`}
                          >
                            <div>
                              <div className="font-display text-lg font-bold text-slate-900">
                                {factory.company_name}
                              </div>
                              <div className="text-xs text-slate-500">
                                {factory.owner_name} · {factory.district}, {factory.state}
                              </div>
                            </div>

                            <div className="text-sm text-slate-700 flex items-start gap-2">
                              <MapPin className="w-4 h-4 text-slate-400 shrink-0 mt-0.5" />
                              <span>
                                {factory.address}, {factory.district}, {factory.state}
                              </span>
                            </div>

                            <div className="text-base font-mono-num font-bold text-slate-900">
                              {factory.phone}
                            </div>

                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-1">
                              <a
                                href={`tel:${factory.phone}`}
                                className="min-h-[48px] px-4 py-2.5 rounded-xl bg-emerald-700 text-white font-semibold text-sm hover:bg-emerald-800 transition-colors inline-flex items-center justify-center gap-2"
                              >
                                <Phone className="w-4 h-4" />
                                {t.callFactoryNow}
                              </a>
                              <a
                                href={`https://www.google.com/maps/dir/?api=1&destination=${factory.lat},${factory.lng}`}
                                target="_blank"
                                rel="noreferrer"
                                className="min-h-[48px] px-4 py-2.5 rounded-xl border border-slate-300 bg-white text-slate-800 font-semibold text-sm hover:bg-slate-50 inline-flex items-center justify-center gap-2"
                              >
                                <Navigation className="w-4 h-4" />
                                {t.openDirections}
                              </a>
                            </div>

                            <button
                              type="button"
                              onClick={() => setSelectedFactoryId(factory.id)}
                              className={`w-full min-h-[44px] px-4 py-2 rounded-xl text-sm font-semibold transition-colors cursor-pointer ${
                                isSelected
                                  ? 'bg-slate-900 text-white'
                                  : 'border border-slate-300 text-slate-800 hover:bg-slate-50'
                              }`}
                            >
                              {isSelected ? t.selectedFactory : t.selectFactoryBtn}
                            </button>
                          </div>
                        );
                      })}
                    </div>

                    <LeafletMap
                      center={[factories[0].lat, factories[0].lng]}
                      zoom={10}
                      heightClass="h-64"
                      markers={factoryMarkers}
                    />
                  </div>
                )}
              </div>

              {/* Order & Listing Details Form */}
              <div className="bg-white border border-slate-200 rounded-2xl p-6 space-y-5">
                <h3 className="font-display text-lg font-bold text-slate-900">
                  {lang === 'te' ? 'పరిమాణం, మీ ధర & పికప్ వివరాలు' : 'Quantity, Your Price & Pickup Details'}
                </h3>

                {formError && (
                  <div className="p-3.5 rounded-xl bg-red-50 border border-red-200 text-sm text-red-800">
                    {formError}
                  </div>
                )}
                {formSuccess && (
                  <div className="p-3.5 rounded-xl bg-emerald-50 border border-emerald-200 text-sm text-emerald-900">
                    {formSuccess}
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                  <div>
                    <label className="block text-sm font-medium text-slate-700 mb-1.5">{t.quantity}</label>
                    <input
                      type="number"
                      min="0.1"
                      step="any"
                      required
                      value={quantity}
                      onChange={(e) => setQuantity(e.target.value)}
                      className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-slate-300 font-mono-num focus:outline-none focus:ring-2 focus:ring-emerald-600"
                    />
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-slate-700 mb-1.5">{t.unit}</label>
                    <select
                      value={unit}
                      onChange={(e) => setUnit(e.target.value)}
                      className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-slate-300 bg-white focus:outline-none focus:ring-2 focus:ring-emerald-600"
                    >
                      <option value="tons">Tons</option>
                      <option value="quintals">Quintals</option>
                      <option value="kg">kg</option>
                      <option value="bundles">Bundles</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-slate-700 mb-1.5">{t.farmerPrice}</label>
                    <input
                      type="number"
                      min="1"
                      step="any"
                      required
                      value={farmerPrice}
                      onChange={(e) => setFarmerPrice(e.target.value)}
                      className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-slate-300 font-mono-num focus:outline-none focus:ring-2 focus:ring-emerald-600"
                    />
                    <p className="text-xs text-slate-500 mt-1">{t.farmerPriceHint}</p>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-4 gap-4">
                  <div>
                    <label className="block text-sm font-medium text-slate-700 mb-1.5">{t.village}</label>
                    <input
                      type="text"
                      required
                      value={village}
                      onChange={(e) => setVillage(e.target.value)}
                      className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-slate-300 focus:outline-none focus:ring-2 focus:ring-emerald-600"
                    />
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-slate-700 mb-1.5">{t.district}</label>
                    <input
                      type="text"
                      required
                      value={district}
                      onChange={(e) => setDistrict(e.target.value)}
                      className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-slate-300 focus:outline-none focus:ring-2 focus:ring-emerald-600"
                    />
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-slate-700 mb-1.5">{t.state}</label>
                    <input
                      type="text"
                      required
                      value={stateName}
                      onChange={(e) => setStateName(e.target.value)}
                      className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-slate-300 focus:outline-none focus:ring-2 focus:ring-emerald-600"
                    />
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-slate-700 mb-1.5">{t.availabilityDate}</label>
                    <input
                      type="date"
                      required
                      value={availabilityDate}
                      onChange={(e) => setAvailabilityDate(e.target.value)}
                      className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-slate-300 font-mono-num focus:outline-none focus:ring-2 focus:ring-emerald-600"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-sm font-medium text-slate-700 mb-1.5">{t.descriptionOptional}</label>
                  <textarea
                    rows={2}
                    value={description}
                    onChange={(e) => setDescription(e.target.value)}
                    className="w-full px-3.5 py-2 rounded-xl border border-slate-300 focus:outline-none focus:ring-2 focus:ring-emerald-600"
                  />
                </div>

                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <label className="text-sm font-medium text-slate-700">{t.mapPinLabel}</label>
                    <button
                      type="button"
                      onClick={handleGetPickupGps}
                      className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-700 hover:text-emerald-900 cursor-pointer"
                    >
                      <LocateFixed className="w-3.5 h-3.5" />
                      {t.useCurrentGps}
                    </button>
                  </div>
                  <p className="text-xs text-slate-500">{t.clickMapHint}</p>
                  <LeafletMap
                    center={[pickupLat, pickupLng]}
                    zoom={10}
                    heightClass="h-56"
                    selectable
                    markers={
                      hasPickupPin
                        ? [{ id: 'pickup-pin', lat: pickupLat, lng: pickupLng, label: village || 'Pickup Pin', kind: 'farmer' }]
                        : []
                    }
                    onSelectLocation={(lat, lng) => {
                      setPickupLat(lat);
                      setPickupLng(lng);
                      setHasPickupPin(true);
                    }}
                  />
                  {hasPickupPin && (
                    <div className="text-xs font-mono-num text-slate-600">
                      {pickupLat.toFixed(5)}, {pickupLng.toFixed(5)}
                    </div>
                  )}
                </div>

                <div className="flex flex-wrap gap-3 pt-2">
                  <button
                    type="button"
                    disabled={submitting || !selectedFactoryId}
                    onClick={() => handleSubmitOrderOrListing('order')}
                    className="min-h-[48px] px-6 py-3 rounded-xl bg-emerald-700 text-white font-semibold text-sm hover:bg-emerald-800 disabled:opacity-50 transition-colors cursor-pointer"
                  >
                    {submitting ? t.loading : t.submitOrderBtn}
                  </button>
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => handleSubmitOrderOrListing('listing')}
                    className="min-h-[48px] px-5 py-3 rounded-xl border border-slate-300 bg-white text-slate-800 font-semibold text-sm hover:bg-slate-50 disabled:opacity-50 transition-colors cursor-pointer"
                  >
                    {t.saveListingBtn}
                  </button>
                </div>
              </div>
            </div>
          )}

          {tab === 'listings' && (
            <div className="space-y-6">
              <div className="bg-white border border-slate-200 rounded-2xl p-6 space-y-4">
                <h2 className="font-display text-xl font-bold text-slate-900">{t.navListingsFactories}</h2>
                {loadingData ? (
                  <p className="text-sm text-slate-500">{t.loading}</p>
                ) : listings.length === 0 ? (
                  <p className="text-sm text-slate-600">{t.noListingsYet}</p>
                ) : (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    {listings.map((item) => (
                      <div key={item.id} className="border border-slate-200 rounded-xl p-4 flex gap-4">
                        <img
                          src={item.image_path}
                          alt="Waste listing"
                          className="w-20 h-20 rounded-lg object-cover border border-slate-200 shrink-0"
                        />
                        <div className="space-y-1 text-sm min-w-0">
                          <div className="font-bold text-slate-900">
                            {lang === 'te' ? item.waste_name_te : item.waste_name_en}
                          </div>
                          <div className="text-slate-700 font-mono-num">
                            {item.quantity} {item.unit} · ₹{item.expected_price}
                          </div>
                          <div className="text-xs text-slate-500">
                            {item.village}, {item.district} · {item.availability_date}
                          </div>
                          {item.ai_visible_condition && (
                            <div className="text-xs text-emerald-800">{item.ai_visible_condition}</div>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="bg-white border border-slate-200 rounded-2xl p-6 space-y-4">
                <h3 className="font-display text-lg font-bold text-slate-900">{t.registeredFactoriesTitle}</h3>
                {factories.length === 0 ? (
                  <p className="text-sm text-slate-600">{t.noFactoriesForWaste}</p>
                ) : (
                  <>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      {factories.map((f) => (
                        <div key={f.id} className="border border-slate-200 rounded-xl p-4 space-y-2 text-sm">
                          <div className="font-bold text-slate-900">{f.company_name}</div>
                          <div className="text-slate-600">{f.address}, {f.district}, {f.state}</div>
                          <a
                            href={`tel:${f.phone}`}
                            className="min-h-[40px] px-4 py-2 rounded-lg bg-emerald-700 text-white font-semibold inline-flex items-center gap-2 hover:bg-emerald-800"
                          >
                            <Phone className="w-3.5 h-3.5" />
                            {f.phone}
                          </a>
                        </div>
                      ))}
                    </div>
                    <LeafletMap
                      center={[factories[0].lat, factories[0].lng]}
                      zoom={10}
                      heightClass="h-64"
                      markers={factoryMarkers}
                    />
                  </>
                )}
              </div>
            </div>
          )}

          {tab === 'orders' && (
            <div className="space-y-4">
              <h2 className="font-display text-xl font-bold text-slate-900">{t.navMyOrders}</h2>
              {activeOrders.length === 0 ? (
                <div className="bg-white border border-slate-200 rounded-2xl p-8 text-center text-slate-600">
                  {t.noOrdersYet}
                </div>
              ) : (
                activeOrders.map((order) => {
                  const trail = orderTrails[order.id] || [];
                  const livePoint = trail[trail.length - 1] || order.latestLocation;
                  const mapMarkers: MapMarker[] = [
                    {
                      id: `p-${order.id}`,
                      lat: order.pickup_lat,
                      lng: order.pickup_lng,
                      label: order.village,
                      kind: 'farmer',
                    },
                    {
                      id: `f-${order.id}`,
                      lat: order.factory_lat,
                      lng: order.factory_lng,
                      label: order.factory_name,
                      kind: 'factory',
                    },
                  ];
                  if (livePoint) {
                    mapMarkers.push({
                      id: `d-${order.id}`,
                      lat: livePoint.lat,
                      lng: livePoint.lng,
                      label: `${order.factory_name} Pickup`,
                      sublabel: order.pickup_note || undefined,
                      kind: 'driver',
                    });
                  }

                  return (
                    <div key={order.id} className="bg-white border border-slate-200 rounded-2xl p-5 space-y-4">
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div>
                          <div className="text-xs text-slate-500 font-mono-num">
                            Order #{order.id} · {order.availability_date}
                          </div>
                          <h3 className="font-display text-lg font-bold text-slate-900">
                            {order.factory_name} ({order.factory_district})
                          </h3>
                        </div>
                        <div className="text-sm font-semibold text-emerald-800">
                          {getStatusLabel(order.status, lang)}
                        </div>
                      </div>

                      <div className="flex flex-col sm:flex-row gap-4">
                        <img
                          src={order.image_path}
                          alt="Waste order"
                          className="w-24 h-24 rounded-xl object-cover border border-slate-200 shrink-0"
                        />
                        <div className="text-sm text-slate-700 space-y-1.5">
                          <div>
                            <strong>{lang === 'te' ? order.waste_name_te : order.waste_name_en}</strong> ·{' '}
                            <span className="font-mono-num">{order.quantity} {order.unit}</span> ·{' '}
                            <span className="font-mono-num font-bold text-slate-900">₹{order.farmer_price}</span>
                          </div>
                          <div className="text-slate-600">
                            {order.factory_address}, {order.factory_district}, {order.factory_state}
                          </div>
                          {order.pickup_note && (
                            <div className="text-xs text-slate-700">{order.pickup_note}</div>
                          )}
                          <a
                            href={`tel:${order.factory_phone}`}
                            className="inline-flex items-center gap-1.5 text-emerald-700 font-semibold pt-0.5"
                          >
                            <Phone className="w-3.5 h-3.5" />
                            {order.factory_phone}
                          </a>
                        </div>
                      </div>

                      <OrderStatusTimeline order={order} lang={lang} />

                      {['accepted', 'on_the_way', 'arrived'].includes(order.status) && (
                        <div className="space-y-2">
                          <div className="text-xs text-slate-600 flex flex-wrap items-center gap-3">
                            {livePoint ? (
                              <>
                                <span className="font-semibold text-emerald-800">
                                  {t.lastUpdated}: {new Date(livePoint.recorded_at).toLocaleTimeString()}
                                </span>
                                <span className="font-mono-num">
                                  {livePoint.lat.toFixed(5)}, {livePoint.lng.toFixed(5)}
                                </span>
                              </>
                            ) : (
                              <span>
                                {lang === 'te'
                                  ? 'ఫ్యాక్టరీ లైవ్ GPS ట్రాకింగ్ ప్రారంభించిన తర్వాత వాహనం స్థానం ఇక్కడ కనిపిస్తుంది.'
                                  : 'Live pickup GPS location appears here once the factory starts the trip.'}
                              </span>
                            )}
                          </div>
                          <LeafletMap
                            center={[order.pickup_lat, order.pickup_lng]}
                            zoom={10}
                            heightClass="h-60"
                            markers={mapMarkers}
                            polyline={trail.map((p) => [p.lat, p.lng])}
                          />
                        </div>
                      )}

                      {order.status === 'picked_up' && (
                        <div className="pt-2">
                          {order.farmer_confirmed === 0 ? (
                            <button
                              type="button"
                              onClick={() => handleFarmerConfirm(order.id)}
                              className="min-h-[48px] px-5 py-3 rounded-xl bg-emerald-700 text-white font-semibold text-sm hover:bg-emerald-800 transition-colors cursor-pointer"
                            >
                              {t.confirmFarmerSale}
                            </button>
                          ) : (
                            <div className="text-sm font-medium text-amber-800">{t.waitingOtherConfirm}</div>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })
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
                      <div className="font-bold text-slate-900">{order.factory_name}</div>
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
            <div className="bg-white border border-slate-200 rounded-2xl p-6 max-w-2xl space-y-4">
              <h2 className="font-display text-xl font-bold text-slate-900">{t.navProfile}</h2>
              {profMessage && (
                <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-sm text-emerald-900">
                  {profMessage}
                </div>
              )}
              <form onSubmit={handleSaveProfile} className="space-y-4">
                <div>
                  <label className="block text-sm font-medium text-slate-700 mb-1.5">{t.fullName}</label>
                  <input
                    type="text"
                    required
                    value={profName}
                    onChange={(e) => setProfName(e.target.value)}
                    className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-slate-300"
                  />
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <label className="block text-sm font-medium text-slate-700 mb-1.5">{t.village}</label>
                    <input
                      type="text"
                      value={profVillage}
                      onChange={(e) => setProfVillage(e.target.value)}
                      className="w-full min-h-[44px] px-3 py-2 rounded-xl border border-slate-300"
                    />
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-slate-700 mb-1.5">{t.district}</label>
                    <input
                      type="text"
                      value={profDistrict}
                      onChange={(e) => setProfDistrict(e.target.value)}
                      className="w-full min-h-[44px] px-3 py-2 rounded-xl border border-slate-300"
                    />
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-slate-700 mb-1.5">{t.state}</label>
                    <input
                      type="text"
                      value={profState}
                      onChange={(e) => setProfState(e.target.value)}
                      className="w-full min-h-[44px] px-3 py-2 rounded-xl border border-slate-300"
                    />
                  </div>
                </div>
                <div className="space-y-2">
                  <label className="block text-sm font-medium text-slate-700">{t.mapPinLabel}</label>
                  <LeafletMap
                    center={[profLat, profLng]}
                    zoom={10}
                    heightClass="h-52"
                    selectable
                    markers={[{ id: 'prof-pin', lat: profLat, lng: profLng, label: profName, kind: 'farmer' }]}
                    onSelectLocation={(lat, lng) => {
                      setProfLat(lat);
                      setProfLng(lng);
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
        {navItems.slice(0, 5).map((item) => {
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
