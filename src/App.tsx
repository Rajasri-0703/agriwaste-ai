import { useEffect, useState } from 'react';
import { AuthPortal } from './components/AuthPortal.tsx';
import { FactoryDashboard } from './components/FactoryDashboard.tsx';
import { FarmerDashboard } from './components/FarmerDashboard.tsx';
import { TRANSLATIONS, type Language } from './i18n/translations.ts';
import { apiFetch, setInMemoryToken } from './lib/api.ts';
import type { AuthUser } from './types.ts';

export default function App() {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [checkingSession, setCheckingSession] = useState(true);
  const [lang, setLang] = useState<Language>(() => {
    try {
      const saved = window.localStorage.getItem('agriwaste_lang');
      return saved === 'te' ? 'te' : 'en';
    } catch {
      return 'en';
    }
  });

  useEffect(() => {
    apiFetch<{ token: string; user: AuthUser }>('/api/auth/me')
      .then((res) => {
        setInMemoryToken(res.token);
        setUser(res.user);
      })
      .catch(() => {
        setInMemoryToken(null);
        setUser(null);
      })
      .finally(() => setCheckingSession(false));
  }, []);

  const toggleLanguage = () => {
    setLang((prev) => {
      const next: Language = prev === 'en' ? 'te' : 'en';
      try {
        window.localStorage.setItem('agriwaste_lang', next);
      } catch {
        // Ignore storage error
      }
      return next;
    });
  };

  const handleLogout = async () => {
    try {
      await apiFetch('/api/auth/logout', { method: 'POST' });
    } catch {
      // Ignore network logout error
    } finally {
      setInMemoryToken(null);
      setUser(null);
    }
  };

  if (checkingSession) {
    return (
      <div className="min-h-screen bg-[#F8FAF7] flex items-center justify-center text-sm text-slate-600">
        {TRANSLATIONS[lang].loading}
      </div>
    );
  }

  if (!user) {
    return (
      <AuthPortal
        lang={lang}
        onToggleLang={toggleLanguage}
        onAuthenticated={(authedUser) => setUser(authedUser)}
      />
    );
  }

  if (user.role === 'farmer') {
    return (
      <FarmerDashboard
        user={user}
        lang={lang}
        onToggleLang={toggleLanguage}
        onLogout={handleLogout}
        onUserUpdated={setUser}
      />
    );
  }

  return (
    <FactoryDashboard
      user={user}
      lang={lang}
      onToggleLang={toggleLanguage}
      onLogout={handleLogout}
      onUserUpdated={setUser}
    />
  );
}
