'use client';

import {
  createContext,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from 'react';
import { Columns2, Monitor, Moon, Sun } from 'lucide-react';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';

type Appearance = 'light' | 'dark' | 'classic' | 'system';
const choices = [
  { value: 'light', label: 'Claro', icon: Sun },
  { value: 'dark', label: 'Escuro', icon: Moon },
  { value: 'classic', label: 'Master Clássico', icon: Columns2 },
  { value: 'system', label: 'Automático', icon: Monitor },
] as const;
const storageKey = 'master-studio-appearance';
const AppearanceContext = createContext<{
  appearance: Appearance;
  select: (appearance: Appearance) => void;
}>({
  appearance: 'system',
  select: () => {},
});

export function AppearanceProvider({ children }: { children: ReactNode }) {
  const [appearance, setAppearance] = useState<Appearance>('system');

  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      try {
        const saved = localStorage.getItem(storageKey);
        const preference = choices.find(choice => choice.value === saved);
        if (preference) setAppearance(preference.value);
      } catch {
        /* Keep system appearance when storage is unavailable. */
      }
    });
    return () => cancelAnimationFrame(frame);
  }, []);

  useEffect(() => {
    const media = matchMedia('(prefers-color-scheme: dark)');
    const apply = () => {
      document.documentElement.dataset.appearance =
        appearance === 'system'
          ? media.matches
            ? 'dark'
            : 'light'
          : appearance;
    };
    apply();
    media.addEventListener('change', apply);
    return () => media.removeEventListener('change', apply);
  }, [appearance]);

  function select(value: Appearance) {
    setAppearance(value);
    try {
      localStorage.setItem(storageKey, value);
    } catch {
      /* Session preference still applies. */
    }
  }

  return (
    <AppearanceContext.Provider value={{ appearance, select }}>
      {children}
    </AppearanceContext.Provider>
  );
}

export function AppearanceControl({ inline = false }: { inline?: boolean }) {
  const { appearance, select } = useContext(AppearanceContext);
  const active = choices.find((choice) => choice.value === appearance)!;
  return inline ? (
    <fieldset
      className="v4-view-switch studio-appearance-options"
      aria-label="Aparência"
    >
      {choices.map(({ value, label, icon: Icon }) => (
        <button
          key={value}
          type="button"
          aria-pressed={appearance === value}
          onClick={() => select(value)}
        >
          <Icon size={16} /> {label}
        </button>
      ))}
    </fieldset>
  ) : (
    <DropdownMenu>
      <DropdownMenuTrigger
        className="studio-icon-button"
        aria-label={`Aparência: ${active.label}`}
      >
        <active.icon size={18} />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="studio-deal-menu">
        {choices.map(({ value, label, icon: Icon }) => (
          <DropdownMenuItem key={value} onClick={() => select(value)}>
            <Icon /> {label}
            {appearance === value && ' · selecionado'}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
