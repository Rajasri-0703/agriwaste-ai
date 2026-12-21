import { LocateFixed } from 'lucide-react';
import { useEffect, useState } from 'react';
import { TRANSLATIONS, type Language } from '../i18n/translations.ts';
import { apiFetch, setInMemoryToken } from '../lib/api.ts';
import type { AuthUser, UserRole, WasteType } from '../types.ts';
import { LeafletMap } from './LeafletMap.tsx';

interface AuthPortalProps {
  lang: Language;
  onToggleLang: () => void;
  onAuthenticated: (user: AuthUser) => void;
}

export function AuthPortal({ lang, onToggleLang, onAuthenticated }: AuthPortalProps) {
  const t = TRANSLATIONS[lang];
  const [role, setRole] = useState<UserRole>('farmer');
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [wasteTypes, setWasteTypes] = useState<WasteType[]>([]);

  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [village, setVillage] = useState('');
  const [district, setDistrict] = useState('');
  const [stateName, setStateName] = useState('');

  // Factory fields
  const [companyName, setCompanyName] = useState('');
  const [ownerName, setOwnerName] = useState('');
  const [address, setAddress] = useState('');
  const [selectedWasteIds, setSelectedWasteIds] = useState<number[]>([]);
  const [pinLat, setPinLat] = useState<number>(16.5062);
  const [pinLng, setPinLng] = useState<number>(80.648);
  const [hasCustomPin, setHasCustomPin] = useState(false);

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [gpsNotice, setGpsNotice] = useState<string | null>(null);

  useEffect(() => {
    apiFetch<{ wasteTypes: WasteType[] }>('/api/waste-types')
      .then((res) => {
        setWasteTypes(res.wasteTypes);
        const paddy = res.wasteTypes.find((w) => w.slug === 'paddy_straw');
        if (paddy) setSelectedWasteIds([paddy.id]);
      })
      .catch(() => undefined);
  }, []);

  const handleUseCurrentGps = () => {
    setGpsNotice(null);
    if (!navigator.geolocation) {
      setGpsNotice(t.gpsUnavailable);
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setPinLat(Number(pos.coords.latitude.toFixed(6)));
        setPinLng(Number(pos.coords.longitude.toFixed(6)));
        setHasCustomPin(true);
      },
      (err) => {
        setGpsNotice(err.code === err.PERMISSION_DENIED ? t.gpsPermissionDenied : t.gpsUnavailable);
      },
      { enableHighAccuracy: true, timeout: 10000 },
    );
  };

  const toggleWasteId = (id: number) => {
    setSelectedWasteIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      if (mode === 'login') {
        const res = await apiFetch<{ token: string; user: AuthUser }>('/api/auth/login', {
          method: 'POST',
          body: JSON.stringify({ role, phone, password }),
        });
        setInMemoryToken(res.token);
        onAuthenticated(res.user);
      } else {
        const payload: Record<string, unknown> = {
          role,
          phone,
          password,
          name: role === 'factory' ? ownerName || name : name,
        };
        if (role === 'farmer') {
          payload.village = village;
          payload.district = district;
          payload.state = stateName;
          if (hasCustomPin) {
            payload.lat = pinLat;
            payload.lng = pinLng;
          }
        } else {
          if (!hasCustomPin) {
            throw new Error(t.clickMapHint);
          }
          payload.companyName = companyName;
          payload.ownerName = ownerName;
          payload.address = address;
          payload.district = district;
          payload.state = stateName;
          payload.lat = pinLat;
          payload.lng = pinLng;
          payload.wasteTypeIds = selectedWasteIds;
        }

        const res = await apiFetch<{ token: string; user: AuthUser }>('/api/auth/register', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        setInMemoryToken(res.token);
        onAuthenticated(res.user);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Authentication failed.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen flex flex-col bg-[#F8FAF7]">
      <header className="bg-white border-b border-slate-200 px-6 py-4">
        <div className="max-w-7xl mx-auto flex items-center justify-between gap-8">
          <span className="font-display text-xl font-bold tracking-tight text-emerald-900 whitespace-nowrap shrink-0">
            {t.brand}
          </span>

          <nav className="hidden md:flex items-center gap-6 text-sm font-medium text-slate-600">
            <button
              type="button"
              onClick={() => setRole('farmer')}
              className={`hover:text-emerald-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                role === 'farmer' ? 'text-emerald-800 underline underline-offset-4' : ''
              }`}
            >
              {t.roleFarmer}
            </button>
            <button
              type="button"
              onClick={() => setRole('factory')}
              className={`hover:text-emerald-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                role === 'factory' ? 'text-emerald-800 underline underline-offset-4' : ''
              }`}
            >
              {t.roleFactory}
            </button>
          </nav>

          <button
            type="button"
            onClick={onToggleLang}
            className="min-h-[40px] px-4 py-2 rounded-lg border border-slate-300 bg-white text-slate-800 text-sm font-semibold hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            {t.languageToggle}
          </button>
        </div>
      </header>

      <main className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 py-8 lg:py-12">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-stretch">
          <div className="lg:col-span-6 flex flex-col justify-between bg-white border border-slate-200 rounded-2xl overflow-hidden">
            <div className="p-6 sm:p-8 space-y-5">
              <div className="text-xs font-medium text-emerald-800">
                {lang === 'te'
                  ? 'వరి గడ్డి · పంట వ్యర్థాలు · ఫ్యాక్టరీ కాల్ & లైవ్ ట్రాకింగ్'
                  : 'Paddy Straw · Crop Residue · Direct Factory Call & Live Tracking'}
              </div>
              <h1 className="font-display text-3xl sm:text-4xl font-bold text-slate-900 leading-tight text-balance">
                {lang === 'te'
                  ? 'పంట వ్యర్థాలను స్కాన్ చేసి, నేరుగా ఫ్యాక్టరీలకు కాల్ చేసి అమ్మండి.'
                  : 'Scan crop waste, call matching factories directly, and track pickup live.'}
              </h1>
              <p className="text-slate-600 text-base leading-relaxed">{t.tagline}</p>

              <div className="pt-2 border-t border-slate-100 space-y-3 text-sm text-slate-700">
                <div>
                  <span className="font-semibold text-slate-900">{t.roleFarmer}:</span> {t.roleFarmerDesc}
                </div>
                <div>
                  <span className="font-semibold text-slate-900">{t.roleFactory}:</span> {t.roleFactoryDesc}
                </div>
              </div>
            </div>

            <div className="h-64 sm:h-72 lg:h-80 w-full bg-emerald-950 relative">
              <img
                src="/src/assets/images/paddy_straw_harvest_1797426940299.jpg"
                alt="Bundled paddy straw in harvested agricultural field"
                referrerPolicy="no-referrer"
                className="w-full h-full object-cover"
              />
            </div>
          </div>

          <div className="lg:col-span-6 bg-white border border-slate-200 rounded-2xl p-6 sm:p-8 flex flex-col justify-start">
            <div className="grid grid-cols-2 gap-1.5 p-1 bg-slate-100 rounded-xl mb-6">
              {(['farmer', 'factory'] as UserRole[]).map((r) => {
                const label = r === 'farmer' ? t.roleFarmer : t.roleFactory;
                return (
                  <button
                    key={r}
                    type="button"
                    onClick={() => {
                      setRole(r);
                      setError(null);
                    }}
                    className={`min-h-[44px] px-3 py-2 rounded-lg text-sm font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                      role === r
                        ? 'bg-emerald-700 text-white'
                        : 'text-slate-700 hover:bg-white/70'
                    }`}
                  >
                    {label}
                  </button>
                );
              })}
            </div>

            <div className="flex items-center gap-6 border-b border-slate-200 mb-6">
              <button
                type="button"
                onClick={() => {
                  setMode('login');
                  setError(null);
                }}
                className={`pb-3 text-sm font-semibold border-b-2 transition-colors cursor-pointer whitespace-nowrap ${
                  mode === 'login'
                    ? 'border-emerald-700 text-emerald-800'
                    : 'border-transparent text-slate-500 hover:text-slate-800'
                }`}
              >
                {t.signIn}
              </button>
              <button
                type="button"
                onClick={() => {
                  setMode('register');
                  setError(null);
                }}
                className={`pb-3 text-sm font-semibold border-b-2 transition-colors cursor-pointer whitespace-nowrap ${
                  mode === 'register'
                    ? 'border-emerald-700 text-emerald-800'
                    : 'border-transparent text-slate-500 hover:text-slate-800'
                }`}
              >
                {t.createAccount}
              </button>
            </div>

            {error && (
              <div className="mb-4 p-3.5 rounded-xl bg-red-50 border border-red-200 text-sm text-red-800">
                {error}
              </div>
            )}

            <form onSubmit={handleSubmit} className="space-y-4">
              {mode === 'register' && role === 'farmer' && (
                <div>
                  <label className="block text-sm font-medium text-slate-700 mb-1.5">{t.fullName}</label>
                  <input
                    type="text"
                    required
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    className="w-full min-h-[44px] px-3.5 py-2.5 rounded-xl border border-slate-300 text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-600"
                  />
                </div>
              )}

              {mode === 'register' && role === 'factory' && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-sm font-medium text-slate-700 mb-1.5">{t.companyName}</label>
                    <input
                      type="text"
                      required
                      value={companyName}
                      onChange={(e) => setCompanyName(e.target.value)}
                      className="w-full min-h-[44px] px-3.5 py-2.5 rounded-xl border border-slate-300 text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-600"
                    />
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-slate-700 mb-1.5">{t.ownerName}</label>
                    <input
                      type="text"
                      required
                      value={ownerName}
                      onChange={(e) => setOwnerName(e.target.value)}
                      className="w-full min-h-[44px] px-3.5 py-2.5 rounded-xl border border-slate-300 text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-600"
                    />
                  </div>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-sm font-medium text-slate-700 mb-1.5">{t.phone}</label>
                  <input
                    type="tel"
                    required
                    placeholder="9876543210"
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    className="w-full min-h-[44px] px-3.5 py-2.5 rounded-xl border border-slate-300 text-slate-900 font-mono-num focus:outline-none focus:ring-2 focus:ring-emerald-600"
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-slate-700 mb-1.5">{t.password}</label>
                  <input
                    type="password"
                    required
                    minLength={6}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    className="w-full min-h-[44px] px-3.5 py-2.5 rounded-xl border border-slate-300 text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-600"
                  />
                </div>
              </div>

              {mode === 'register' && role === 'farmer' && (
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <label className="block text-sm font-medium text-slate-700 mb-1.5">{t.village}</label>
                    <input
                      type="text"
                      value={village}
                      onChange={(e) => setVillage(e.target.value)}
                      className="w-full min-h-[44px] px-3 py-2 rounded-xl border border-slate-300 text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-600"
                    />
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-slate-700 mb-1.5">{t.district}</label>
                    <input
                      type="text"
                      value={district}
                      onChange={(e) => setDistrict(e.target.value)}
                      className="w-full min-h-[44px] px-3 py-2 rounded-xl border border-slate-300 text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-600"
                    />
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-slate-700 mb-1.5">{t.state}</label>
                    <input
                      type="text"
                      value={stateName}
                      onChange={(e) => setStateName(e.target.value)}
                      className="w-full min-h-[44px] px-3 py-2 rounded-xl border border-slate-300 text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-600"
                    />
                  </div>
                </div>
              )}

              {mode === 'register' && role === 'factory' && (
                <>
                  <div>
                    <label className="block text-sm font-medium text-slate-700 mb-1.5">{t.address}</label>
                    <input
                      type="text"
                      required
                      value={address}
                      onChange={(e) => setAddress(e.target.value)}
                      className="w-full min-h-[44px] px-3.5 py-2.5 rounded-xl border border-slate-300 text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-600"
                    />
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-sm font-medium text-slate-700 mb-1.5">{t.district}</label>
                      <input
                        type="text"
                        required
                        value={district}
                        onChange={(e) => setDistrict(e.target.value)}
                        className="w-full min-h-[44px] px-3.5 py-2.5 rounded-xl border border-slate-300 text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-600"
                      />
                    </div>
                    <div>
                      <label className="block text-sm font-medium text-slate-700 mb-1.5">{t.state}</label>
                      <input
                        type="text"
                        required
                        value={stateName}
                        onChange={(e) => setStateName(e.target.value)}
                        className="w-full min-h-[44px] px-3.5 py-2.5 rounded-xl border border-slate-300 text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-600"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="block text-sm font-medium text-slate-700 mb-2">{t.acceptedWastes}</label>
                    <div className="grid grid-cols-2 gap-2">
                      {wasteTypes.map((wt) => (
                        <label
                          key={wt.id}
                          className="flex items-center gap-2.5 min-h-[44px] px-3 py-2 rounded-xl border border-slate-200 cursor-pointer hover:bg-slate-50 text-sm"
                        >
                          <input
                            type="checkbox"
                            checked={selectedWasteIds.includes(wt.id)}
                            onChange={() => toggleWasteId(wt.id)}
                            className="w-4 h-4 accent-emerald-700"
                          />
                          <span>{lang === 'te' ? wt.name_te : wt.name_en}</span>
                        </label>
                      ))}
                    </div>
                  </div>

                  <div className="space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <label className="text-sm font-medium text-slate-700">{t.mapPinLabel}</label>
                      <button
                        type="button"
                        onClick={handleUseCurrentGps}
                        className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-700 hover:text-emerald-900 cursor-pointer"
                      >
                        <LocateFixed className="w-3.5 h-3.5" />
                        {t.useCurrentGps}
                      </button>
                    </div>
                    <p className="text-xs text-slate-500">{t.clickMapHint}</p>
                    {gpsNotice && <p className="text-xs text-amber-700">{gpsNotice}</p>}
                    <LeafletMap
                      center={[pinLat, pinLng]}
                      zoom={10}
                      heightClass="h-52"
                      selectable
                      markers={
                        hasCustomPin
                          ? [{ id: 'fac-pin', lat: pinLat, lng: pinLng, label: companyName || 'Factory Pin', kind: 'factory' }]
                          : []
                      }
                      onSelectLocation={(lat, lng) => {
                        setPinLat(lat);
                        setPinLng(lng);
                        setHasCustomPin(true);
                      }}
                    />
                    {hasCustomPin && (
                      <div className="text-xs font-mono-num text-slate-600">
                        {pinLat.toFixed(5)}, {pinLng.toFixed(5)}
                      </div>
                    )}
                  </div>
                </>
              )}

              <button
                type="submit"
                disabled={loading}
                className="w-full min-h-[48px] px-6 py-3 rounded-xl bg-emerald-700 text-white font-semibold text-base hover:bg-emerald-800 disabled:opacity-60 transition-colors cursor-pointer"
              >
                {loading ? t.loading : mode === 'login' ? t.signIn : t.createAccount}
              </button>
            </form>
          </div>
        </div>
      </main>
    </div>
  );
}
